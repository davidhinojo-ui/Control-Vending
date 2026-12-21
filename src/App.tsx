/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useRef, FormEvent } from 'react';
import { auth, db, login, logout, handleFirestoreError, OperationType } from './firebase';
import { onAuthStateChanged, User } from 'firebase/auth';
import { 
  collection, 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc,
  deleteDoc,
  deleteField,
  query, 
  getDocs, 
  orderBy, 
  limit,
  onSnapshot,
  where,
  writeBatch
} from 'firebase/firestore';
import { format, isAfter, parseISO, addDays, subDays, differenceInDays } from 'date-fns';
import { 
  ClipboardCheck, 
  Thermometer, 
  Truck, 
  Package, 
  PackageCheck,
  AlertTriangle, 
  GraduationCap, 
  LogOut, 
  LogIn,
  RefreshCw,
  Settings,
  ChevronRight,
  Menu,
  X,
  Download,
  FileText,
  CheckCircle2,
  Trash2,
  ShieldCheck,
  Bell,
  Mail,
  Sparkles,
  Clock,
  ChevronUp,
  ChevronDown,
  History
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

// Types
type Plan = 'trazabilidad' | 'limpieza' | 'temperaturas' | 'vending' | 'incidencias' | 'formacion';

function useAutoSave<T>(key: string, initialState: T, isEditing: boolean) {
  const [formData, setFormData] = useState<T>(initialState);
  const [hasDraft, setHasDraft] = useState(false);

  useEffect(() => {
    if (isEditing) {
      setHasDraft(false);
      return;
    }
    const saved = localStorage.getItem(`draft_${key}`);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (JSON.stringify(parsed) !== JSON.stringify(initialState)) {
          setHasDraft(true);
        }
      } catch (e) {
        localStorage.removeItem(`draft_${key}`);
      }
    }
  }, [key, isEditing]);

  useEffect(() => {
    if (isEditing) return;
    const timeout = setTimeout(() => {
      localStorage.setItem(`draft_${key}`, JSON.stringify(formData));
    }, 1000);
    return () => clearTimeout(timeout);
  }, [formData, key, isEditing]);

  const restoreDraft = () => {
    const saved = localStorage.getItem(`draft_${key}`);
    if (saved) {
      setFormData(JSON.parse(saved));
      setHasDraft(false);
    }
  };

  const clearDraft = () => {
    localStorage.removeItem(`draft_${key}`);
    setHasDraft(false);
  };

  return { formData, setFormData, hasDraft, restoreDraft, clearDraft };
}

function DraftAlert({ onRestore, onClear }: { onRestore: () => void, onClear: () => void }) {
  return (
    <motion.div 
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      className="bg-blue-50 border border-blue-100 p-3 rounded-xl mb-4 flex items-center justify-between"
    >
      <div className="flex items-center gap-2 text-blue-800">
        <Clock className="w-4 h-4" />
        <span className="text-[11px] font-bold uppercase tracking-tight">Borrador disponible</span>
      </div>
      <div className="flex gap-2">
        <button onClick={onClear} className="text-[10px] font-bold text-slate-400 hover:text-slate-600 px-2 py-1 uppercase">Ignorar</button>
        <button onClick={onRestore} className="text-[10px] font-bold bg-blue-600 text-white px-3 py-1 rounded-lg hover:bg-blue-700 shadow-sm uppercase">Restaurar</button>
      </div>
    </motion.div>
  );
}

// Footer Component
function ViewFooter() {
  return (
    <div className="mt-8 sm:mt-12 pt-4 sm:pt-6 border-t border-slate-200 text-center">
      <p className="text-[9px] sm:text-[10px] text-slate-400 font-medium leading-relaxed">
        CLYSA (Centro de Laboratorio y Salud Ambiental). C/ Las Lomas, n23 planta -1, Prado del Rey (Cádiz) / Tlf.: 66194 96 95 / 856 SO 62 51
      </p>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [activePlan, setActivePlan] = useState<Plan>('temperaturas');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [expiringToday, setExpiringToday] = useState<any[]>([]);
  const [todayStr, setTodayStr] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  const isSimulatingRef = useRef(false);
  const lastCheckedDayRef = useRef(format(new Date(), 'yyyy-MM-dd'));
  const [settings, setSettings] = useState<any>({
    enable_email_alerts: false,
    enable_temp_alerts: false,
    show_ui_alerts: true,
    temp_oscillation: 0.5,
    active_machines: {
      vending: true,
      jofemar: true,
      freezer_a: true,
      freezer_b: false,
      combo: true,
      corbero: true
    }
  });

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setLoading(false);
    });

    // Listen to global settings in real time
    const unsubscribeSettings = onSnapshot(doc(db, 'settings', 'global'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        setSettings((prev: any) => ({
          ...prev,
          ...data,
          temp_oscillation: data.temp_oscillation !== undefined && data.temp_oscillation !== null ? Number(data.temp_oscillation) : (prev.temp_oscillation ?? 0.5),
          active_machines: {
            ...prev.active_machines,
            ...(data.active_machines || {})
          }
        }));
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'settings/global');
    });

    return () => {
      unsubscribeAuth();
      unsubscribeSettings();
    };
  }, []);

  // Simulation Logic, Daily Auto-Update & Global Notifications
  useEffect(() => {
    if (!user) return;

    let unsubscribeVending: (() => void) | undefined;

    if (user.email === 'davidhinojo@gmail.com') {
      runSimulation();
      checkTemperatureAlerts();
      checkFoodAlerts();
    }

    // Global notification for expiring products
    const q = query(collection(db, 'vending_products'));
    unsubscribeVending = onSnapshot(q, (snap) => {
      const products = snap.docs.map(d => ({ id: d.id, ...d.data() } as any));
      const currentToday = format(new Date(), 'yyyy-MM-dd');
      const expiring = products.filter(p => p.expiry_date === currentToday);
      setExpiringToday(expiring);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'vending_products');
    });

    // Check automatically when the day changes (e.g., midnight rollover or returning to tab on a new day)
    const checkDayRollover = () => {
      const nowStr = format(new Date(), 'yyyy-MM-dd');
      if (nowStr !== lastCheckedDayRef.current) {
        lastCheckedDayRef.current = nowStr;
        setTodayStr(nowStr);
        if (user.email === 'davidhinojo@gmail.com') {
          runSimulation();
          checkTemperatureAlerts();
          checkFoodAlerts();
        }
      }
    };

    const intervalId = setInterval(checkDayRollover, 60000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkDayRollover();
      }
    };
    window.addEventListener('focus', checkDayRollover);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (unsubscribeVending) unsubscribeVending();
      clearInterval(intervalId);
      window.removeEventListener('focus', checkDayRollover);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [user]);

  const checkTemperatureAlerts = async () => {
    try {
      await fetch('/api/check-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail: 'davidhinojo@gmail.com' })
      });
    } catch (error) {
      console.error("Failed to check temperature alerts:", error);
    }
  };

  const checkFoodAlerts = async () => {
    try {
      await fetch('/api/check-food-alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail: 'davidhinojo@gmail.com' })
      });
    } catch (error) {
      console.error("Failed to check food alerts:", error);
    }
  };

  const runSimulation = async () => {
    if (isSimulatingRef.current) return;
    isSimulatingRef.current = true;
    setSimulating(true);
    try {
      const responsibles = ["David H.", "Lui Benitez"];

      // Read latest settings directly from Firestore so we never use stale defaults
      let latestSettings: any = settings;
      try {
        const settingsSnap = await getDoc(doc(db, 'settings', 'global'));
        if (settingsSnap.exists()) {
          latestSettings = settingsSnap.data() || {};
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, 'settings/global');
        return;
      }

      const active = {
        vending: true,
        jofemar: true,
        freezer_a: true,
        freezer_b: false,
        combo: true,
        corbero: true,
        ...(latestSettings.active_machines || {})
      };

      // Get recent records sorted by date desc to find the latest manual entry
      const q = query(collection(db, 'temperature_records'), orderBy('date', 'desc'), limit(365));
      let baseSnap;
      try {
        baseSnap = await getDocs(q);
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'temperature_records');
        return;
      }

      const existingTempDates = new Set<string>();
      const allTempDocs = baseSnap ? baseSnap.docs.map(d => {
        existingTempDates.add(d.id);
        return d.data();
      }) : [];

      const manualDoc = allTempDocs.find(r => r.is_manual === true);
      const latestDoc = manualDoc || allTempDocs[0] || null;

      let base: any = {
        vending_temp: 4.0,
        jofemar_temp: 4.0,
        freezer_temp: -20.0,
        freezer_b_temp: -20.0,
        combo_frigo_temp: 4.0,
        combo_congelador_temp: -18.0,
        corbero_frigo_temp: 4.0,
        corbero_congelador_temp: -18.0
      };

      if (latestDoc) {
        base = {
          ...base,
          ...latestDoc
        };
      }

      // Variable oscillation configured by the user (fallback to manual record's oscillation, then 0.5)
      const rawOsc = latestSettings.temp_oscillation ?? manualDoc?.oscillation ?? 0.5;
      const maxOscillation = Math.max(0, typeof rawOsc === 'number' && !isNaN(rawOsc) ? rawOsc : parseFloat(String(rawOsc)) || 0);

      const getOscillated = (val: any, fallbackIfUndefined: number) => {
        if (val === null || val === '-' || val === '') return null;
        const effectiveVal = val === undefined ? fallbackIfUndefined : val;
        const baseVal = typeof effectiveVal === 'number' ? effectiveVal : parseFloat(String(effectiveVal).replace(',', '.'));
        if (isNaN(baseVal)) return null;
        if (maxOscillation === 0) return parseFloat(baseVal.toFixed(1));
        const oscillation = (Math.random() * 2 * maxOscillation) - maxOscillation; // -maxOsc to +maxOsc
        return parseFloat((baseVal + oscillation).toFixed(1));
      };

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      // Build list of dates to ensure exist:
      // 1) All days from the last manual record up to today (capped at 90 days)
      // 2) Last 31 days for initial backfill / cleaning records
      const tempDatesToCheck = new Set<string>();
      for (let i = 0; i < 31; i++) {
        tempDatesToCheck.add(format(subDays(today, i), 'yyyy-MM-dd'));
      }
      if (manualDoc?.date) {
        const manualDate = parseISO(manualDoc.date);
        const daysSinceManual = differenceInDays(today, manualDate);
        const maxBackfill = Math.min(Math.max(daysSinceManual, 0), 90);
        for (let i = 1; i <= maxBackfill; i++) {
          tempDatesToCheck.add(format(addDays(manualDate, i), 'yyyy-MM-dd'));
        }
      }

      const sortedDates = Array.from(tempDatesToCheck).sort();
      for (const dateStr of sortedDates) {
        if (!existingTempDates.has(dateStr)) {
          const randomResponsible = manualDoc?.responsible || responsibles[Math.floor(Math.random() * responsibles.length)];
          const tempRef = doc(db, 'temperature_records', dateStr);
          try {
            await setDoc(tempRef, {
              date: dateStr,
              is_manual: false,
              oscillation: maxOscillation,
              vending_temp: active.vending ? getOscillated(base.vending_temp, 4.0) : null,
              jofemar_temp: active.jofemar ? getOscillated(base.jofemar_temp, 4.0) : null,
              freezer_temp: active.freezer_a ? getOscillated(base.freezer_temp, -20.0) : null,
              freezer_b_temp: active.freezer_b ? getOscillated(base.freezer_b_temp, -20.0) : null,
              combo_frigo_temp: active.combo ? getOscillated(base.combo_frigo_temp, 4.0) : null,
              combo_congelador_temp: active.combo ? getOscillated(base.combo_congelador_temp, -18.0) : null,
              corbero_frigo_temp: active.corbero ? getOscillated(base.corbero_frigo_temp !== undefined ? base.corbero_frigo_temp : base.combo_frigo_temp, 4.0) : null,
              corbero_congelador_temp: active.corbero ? getOscillated(base.corbero_congelador_temp !== undefined ? base.corbero_congelador_temp : base.combo_congelador_temp, -18.0) : null,
              responsible: randomResponsible
            });
          } catch (error) {
            handleFirestoreError(error, OperationType.WRITE, `temperature_records/${dateStr}`);
          }
        }
      }

      // 2. Cleaning Simulation (Normativa Compliant - last 31 days)
      for (let i = 0; i < 31; i++) {
        const date = subDays(today, i);
        const dateStr = format(date, 'yyyy-MM-dd');
        const randomResponsible = responsibles[Math.floor(Math.random() * responsibles.length)];

        const cleaningRef = doc(db, 'cleaning_records', dateStr);
        const cleaningSnap = await getDoc(cleaningRef);
        if (!cleaningSnap.exists()) {
          const tasksToMark: Record<string, string> = {
            'suelo_zona_clientes': 'X',
            'maquinas_exterior': 'X',
            'manos': 'X',
            'utiles_limpieza': 'X'
          };

          // Weekly tasks (S) - Every Monday
          if (date.getDay() === 1) {
            tasksToMark['resto_suelos'] = 'X';
            tasksToMark['estanterias'] = 'X';
            tasksToMark['cubo_residuos'] = 'X';
            tasksToMark['aseo'] = 'X';
          }

          // Monthly tasks (M) - 1st of month
          if (date.getDate() === 1) {
            tasksToMark['nevera_frigorifica'] = 'X';
          }

          // Annual tasks (A) - Jan 1st
          if (date.getMonth() === 0 && date.getDate() === 1) {
            tasksToMark['paredes_techo'] = 'X';
            tasksToMark['maquinas_interior'] = 'X';
            tasksToMark['arcon_congelador'] = 'X';
          }

          await setDoc(cleaningRef, {
            date: dateStr,
            tasks: tasksToMark,
            responsible: randomResponsible
          });
        }
      }

      // Update last simulation date in settings
      await setDoc(doc(db, 'settings', 'global'), {
        last_simulation_date: format(today, 'yyyy-MM-dd'),
      }, { merge: true });

    } catch (error) {
      console.error("Simulation failed:", error);
    } finally {
      isSimulatingRef.current = false;
      setSimulating(false);
    }
  };

  const seedSuppliers = async () => {
    const suppliers = [
      { name: "DIZVALLE", products: "SNACKS, BEBIDAS ETC...", ngrsa: "40.06531/CA" },
      { name: "SECTOR VENDING SL", products: "SNACKS, BEBIDAS ETC...", ngrsa: "40.046405/C" },
      { name: "S.COOP ANDALUZA GOLOSINAS GONZALEZ EHIJAS", products: "SNACKS, BEBIDAS ETC...", ngrsa: "40.076051/CA" }
    ];

    for (const s of suppliers) {
      await setDoc(doc(db, 'suppliers', s.name), s);
    }
    alert("Proveedores inicializados correctamente.");
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <motion.div 
          animate={{ rotate: 360 }}
          transition={{ repeat: Infinity, duration: 1, ease: "linear" }}
        >
          <RefreshCw className="w-8 h-8 text-blue-600" />
        </motion.div>
      </div>
    );
  }

  if (!user || user.email !== 'davidhinojo@gmail.com') {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center">
          <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-6">
            <Settings className="w-8 h-8 text-blue-600" />
          </div>
          <h1 className="text-2xl font-bold text-slate-900 mb-2">EL BOSQUE VENDING 24H</h1>
          <p className="text-slate-500 mb-8">Acceso restringido para el administrador.</p>
          <button 
            onClick={login}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 rounded-xl transition-colors flex items-center justify-center gap-2"
          >
            <LogIn className="w-5 h-5" />
            Iniciar Sesión con Google
          </button>
        </div>
      </div>
    );
  }

  const navItems = [
    { id: 'temperaturas', label: 'Control Temperaturas', icon: Thermometer },
    { id: 'limpieza', label: 'Limpieza y Desinfección', icon: ClipboardCheck },
    { id: 'trazabilidad', label: 'Listado Proveedores', icon: Truck },
    { id: 'vending', label: 'Máquina Comidas', icon: Package },
    { id: 'incidencias', label: 'Incidencias', icon: AlertTriangle },
    { id: 'formacion', label: 'Formación', icon: GraduationCap },
    { id: 'settings', label: 'Ajustes', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Sidebar Mobile Overlay */}
      <AnimatePresence>
        {isSidebarOpen && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsSidebarOpen(false)}
            className="fixed inset-0 bg-black/20 backdrop-blur-sm z-40 lg:hidden"
          />
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <aside className={`
        fixed inset-y-0 left-0 w-64 bg-white border-r border-slate-200 z-50 transition-transform duration-300 lg:translate-x-0 lg:static
        ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
      `}>
        <div className="h-full flex flex-col p-4 sm:p-5">
          <div className="flex items-center gap-2 mb-6 sm:mb-8">
            <div className="w-8 h-8 sm:w-9 sm:h-9 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg shadow-blue-200">
              <ClipboardCheck className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <div>
              <h2 className="font-bold text-slate-900 leading-tight tracking-tight text-xs sm:text-sm uppercase">EL BOSQUE</h2>
              <p className="text-[8px] sm:text-[9px] font-bold text-blue-600 uppercase tracking-widest">Vending 24h</p>
            </div>
          </div>

          <nav className="flex-1 space-y-0.5">
            {navItems.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setActivePlan(item.id as Plan);
                  setIsSidebarOpen(false);
                }}
                className={`
                  w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all
                  ${activePlan === item.id 
                    ? 'bg-blue-50 text-blue-600' 
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}
                `}
              >
                <item.icon className={`w-4 h-4 sm:w-4.5 sm:h-4.5 ${activePlan === item.id ? 'text-blue-600' : 'text-slate-400'}`} />
                <span className="truncate">{item.label}</span>
                {activePlan === item.id && <ChevronRight className="w-3 h-3 sm:w-3.5 sm:h-3.5 ml-auto" />}
              </button>
            ))}
          </nav>

          <div className="mt-auto pt-4 border-t border-slate-100">
            <div className="flex items-center gap-2 mb-3 px-1">
              <img src={user.photoURL || ''} className="w-6 h-6 sm:w-7 sm:h-7 rounded-full border border-slate-200" referrerPolicy="no-referrer" />
              <div className="flex-1 min-w-0">
                <p className="text-[10px] sm:text-xs font-semibold text-slate-900 truncate">{user.displayName}</p>
                <p className="text-[8px] sm:text-[10px] text-slate-500 truncate">{user.email}</p>
              </div>
            </div>
            <button 
              onClick={logout}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-[10px] sm:text-xs font-medium text-red-600 hover:bg-red-50 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Cerrar Sesión
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header className="h-14 sm:h-16 bg-white/80 border-b border-slate-200 flex items-center justify-between px-4 sm:px-6 sticky top-0 z-30 backdrop-blur-md">
          <div className="flex items-center gap-3 sm:gap-4 min-w-0">
            <button 
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden p-1.5 hover:bg-slate-100 rounded-lg shrink-0"
            >
              <Menu className="w-5 h-5 text-slate-600" />
            </button>
            <h1 className="text-sm sm:text-lg font-bold text-slate-900 truncate">
              {navItems.find(i => i.id === activePlan)?.label}
            </h1>
          </div>
          
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {simulating && (
              <span className="hidden sm:flex text-[10px] text-blue-600 animate-pulse items-center gap-1">
                <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                Sincronizando...
              </span>
            )}
            <button 
              onClick={() => setIsExportModalOpen(true)}
              className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-2.5 py-1.5 rounded-lg text-[10px] sm:text-xs font-semibold transition-colors shadow-sm"
            >
              <Download className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              <span className="hidden xs:inline">Exportar</span>
              <span className="xs:hidden">PDF</span>
            </button>
          </div>
        </header>

        <div className="flex-1 p-4 sm:p-6 overflow-auto">
          <div className="max-w-6xl mx-auto space-y-6">
            <AnimatePresence>
            </AnimatePresence>

            {activePlan === 'temperaturas' && <TemperatureView settings={settings} todayStr={todayStr} />}
            {activePlan === 'limpieza' && <CleaningView />}
            {activePlan === 'trazabilidad' && <SuppliersView />}
            {activePlan === 'vending' && <VendingView settings={settings} />}
            {activePlan === 'incidencias' && <IncidentsView />}
            {activePlan === 'formacion' && <TrainingView />}
            {activePlan === 'settings' && <SettingsView settings={settings} onUpdate={setSettings} />}
          </div>
        </div>
      </main>

      <AnimatePresence>
        {isExportModalOpen && (
          <ExportModal onClose={() => setIsExportModalOpen(false)} settings={settings} />
        )}
      </AnimatePresence>
    </div>
  );
}

// --- Export Modal ---

function ExportModal({ onClose, settings }: { onClose: () => void, settings: any }) {
  const [selectedPlans, setSelectedPlans] = useState<Plan[]>(['temperaturas', 'limpieza', 'trazabilidad', 'vending', 'incidencias', 'formacion']);
  const [isExporting, setIsExporting] = useState(false);
  const [startDate, setStartDate] = useState(format(subDays(new Date(), 30), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(format(new Date(), 'yyyy-MM-dd'));
  const activeMachines = {
    vending: true,
    jofemar: true,
    freezer_a: true,
    freezer_b: false,
    combo: true,
    corbero: true,
    ...(settings.active_machines || {})
  };

  const plans: { id: Plan; label: string; subtitle: string }[] = [
    { id: 'temperaturas', label: 'REGISTRO DE TEMPERATURAS', subtitle: 'Plan de Control de Temperaturas - Revisión 01' },
    { id: 'limpieza', label: 'LIMPIEZA Y DESINFECCIÓN - REGISTRO DIARIO', subtitle: 'Plan de Higiene - Revisión 01' },
    { id: 'trazabilidad', label: 'PLAN DE TRAZABILIDAD - LISTADO DE PROVEEDORES', subtitle: 'Revisión 01' },
    { id: 'vending', label: 'MÁQUINA EXPENDEDORA DE COMIDAS', subtitle: 'Plan de Trazabilidad - Revisión 01' },
    { id: 'incidencias', label: 'REGISTRO DE INCIDENCIAS Y ACCIONES CORRECTORAS', subtitle: 'Gestión de Incidencias - Revisión 01' },
    { id: 'formacion', label: 'PLAN DE FORMACIÓN DE MANIPULADORES', subtitle: 'Registro de Empleados y Actividades Formativas - Revisión 01' },
  ];

  const togglePlan = (id: Plan) => {
    setSelectedPlans(prev => 
      prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]
    );
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const pdf = new jsPDF('p', 'mm', 'a4');
      const container = document.createElement('div');
      container.style.position = 'absolute';
      container.style.left = '-9999px';
      container.style.top = '0';
      container.style.width = '210mm'; // A4 width
      container.style.backgroundColor = 'white';
      document.body.appendChild(container);

      for (let i = 0; i < selectedPlans.length; i++) {
        const planId = selectedPlans[i];
        const plan = plans.find(p => p.id === planId);
        const planLabel = plan?.label || '';
        const planSubtitle = plan?.subtitle || '';
        
        const section = document.createElement('div');
        section.style.width = '210mm';
        section.style.backgroundColor = 'white';
        section.style.boxSizing = 'border-box';
        section.style.fontFamily = 'Helvetica, Arial, sans-serif';
        
        // Create Header for capture
        const headerDiv = document.createElement('div');
        headerDiv.style.width = '210mm';
        headerDiv.style.padding = '10mm 15mm 5mm 15mm';
        headerDiv.style.boxSizing = 'border-box';
        headerDiv.style.backgroundColor = 'white';
        headerDiv.innerHTML = `
          <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 4px solid #1e293b; padding-bottom: 12px;">
            <div style="flex: 0 0 auto; min-width: 170px;">
              <h1 style="font-size: 24px; font-weight: 900; margin: 0; color: #0f172a; letter-spacing: -0.02em; text-transform: uppercase;">EL BOSQUE</h1>
              <h2 style="font-size: 14px; font-weight: 700; margin: 0; color: #334155; margin-top: -2px;">VENDING 24H</h2>
              <div style="display: flex; align-items: center; gap: 8px; margin-top: 6px;">
                <span style="font-size: 9px; background-color: #0f172a; padding: 2px 6px; border-radius: 4px; color: white; font-weight: 800;">APPCC</span>
                <span style="font-size: 9px; color: #64748b; font-weight: 600;">Control de Calidad Alimentaria</span>
              </div>
            </div>
            <div style="text-align: right; flex: 1; margin-left: 20px;">
              <h3 style="font-size: 16px; font-weight: 900; color: #0f172a; margin: 0; text-transform: uppercase; line-height: 1.2;">${planLabel}</h3>
              <p style="font-size: 11px; color: #475569; margin: 4px 0 0 0; font-weight: 600;">${planSubtitle}</p>
              <div style="margin-top: 8px; display: inline-block; background-color: #f1f5f9; border: 1px solid #cbd5e1; padding: 3px 8px; border-radius: 4px;">
                <span style="font-size: 8.5px; color: #64748b; font-weight: 700; margin-right: 4px;">REF:</span>
                <span style="font-size: 8.5px; color: #1e293b; font-weight: 800;">EB-${planId.toUpperCase()}-2026</span>
              </div>
            </div>
          </div>
        `;
        container.appendChild(headerDiv);

        // Content div for table capture
        const contentDiv = document.createElement('div');
        contentDiv.style.width = '210mm';
        contentDiv.style.padding = '0 15mm 20mm 15mm';
        contentDiv.style.boxSizing = 'border-box';
        contentDiv.style.backgroundColor = 'white';
        contentDiv.id = `content-${planId}`;
        contentDiv.innerHTML = `<p style="text-align: center; padding: 60px; color: #94a3b8; font-size: 14px;">Cargando registros...</p>`;
        container.appendChild(contentDiv);

        // Fetch data and render table (limit increased for complete report)
        const collectionName = planId === 'temperaturas' ? 'temperature_records' : 
                               planId === 'limpieza' ? 'cleaning_records' : 
                               planId === 'trazabilidad' ? 'suppliers' : 
                               planId === 'vending' ? 'vending_products' : 
                               planId === 'incidencias' ? 'incidents' : 'training_records';
        
        const dateField = planId === 'trazabilidad' ? null : 
                          planId === 'vending' ? 'entry_date' : 'date';

        const constraints: any[] = [];
        if (dateField) {
          if (startDate) constraints.push(where(dateField, '>=', startDate));
          if (endDate) constraints.push(where(dateField, '<=', endDate));
          constraints.push(orderBy(dateField, 'desc'));
        } else {
          constraints.push(orderBy('name', 'desc'));
        }

        const q = query(collection(db, collectionName), ...constraints, limit(100));
        const snap = await getDocs(q);
        const data = snap.docs.map(d => ({ id: d.id, ...d.data() }));

        if (data.length === 0) {
          contentDiv.innerHTML = '<div style="text-align: center; padding: 80px; color: #94a3b8; border: 2px dashed #e2e8f0; border-radius: 16px; font-weight: 500; font-size: 14px;">No existen registros digitalizados para este anexo en el periodo seleccionado.</div>';
          
          const headerCanvas = await html2canvas(headerDiv, { scale: 3, useCORS: true, backgroundColor: '#ffffff', logging: false });
          const contentCanvas = await html2canvas(contentDiv, { scale: 3, useCORS: true, backgroundColor: '#ffffff', logging: false });
          
          if (i > 0) pdf.addPage();
          const imgWidth = 210;
          const headerH = (headerCanvas.height * imgWidth) / headerCanvas.width;
          const contentH = (contentCanvas.height * imgWidth) / contentCanvas.width;
          
          pdf.addImage(headerCanvas.toDataURL('image/png', 1.0), 'PNG', 0, 0, imgWidth, headerH, undefined, 'FAST');
          pdf.addImage(contentCanvas.toDataURL('image/png', 1.0), 'PNG', 0, headerH, imgWidth, contentH, undefined, 'FAST');
        } else {
          // Prepare headers
          let headers: string[] = [];
          let fields: string[] = [];
          if (planId === 'temperaturas') {
            headers = ['Fecha']; fields = ['date'];
            if (activeMachines.vending) { headers.push('M. Comidas'); fields.push('vending_temp'); }
            if (activeMachines.jofemar) { headers.push('M. Jofemar'); fields.push('jofemar_temp'); }
            if (activeMachines.freezer_a) { headers.push('Arcón Peq'); fields.push('freezer_temp'); }
            if (activeMachines.freezer_b) { headers.push('Arcón Gde'); fields.push('freezer_b_temp'); }
            if (activeMachines.combo) { headers.push('Combo F/C'); fields.push('combo'); }
            if (activeMachines.corbero) { headers.push('Corberó F/C'); fields.push('corbero'); }
            headers.push('Firma'); fields.push('responsible');
          } else if (planId === 'limpieza') {
            const cleaningTasks = [
              { id: 'suelo_zona_clientes', label: 'Suelo zona clientes (D)' },
              { id: 'resto_suelos', label: 'Resto de suelos (S)' },
              { id: 'paredes_techo', label: 'Paredes y techo (A)' },
              { id: 'nevera_frigorifica', label: 'Nevera frigorífica (M)' },
              { id: 'maquinas_exterior', label: 'Máquinas exterior (D)' },
              { id: 'maquinas_interior', label: 'Máquinas interior (A)' },
              { id: 'arcon_congelador', label: 'Arcón congelador (A)' },
              { id: 'estanterias', label: 'Estanterías (S)' },
              { id: 'cubo_residuos', label: 'Cubo residuos (S)' },
              { id: 'manos', label: 'Manos (D)' },
              { id: 'utiles_limpieza', label: 'Útiles limpieza (D)' },
              { id: 'aseo', label: 'ASEO (S)' },
            ];
            headers = ['Fecha', ...cleaningTasks.map(t => t.label), 'Firma'];
            fields = ['date', ...cleaningTasks.map(t => t.id), 'responsible'];
          } else if (planId === 'trazabilidad') {
            headers = ['Proveedor', 'Productos Suministrados', 'N.NGRSA / R.I.A.A.'];
            fields = ['name', 'products', 'ngrsa'];
          } else if (planId === 'vending') {
            headers = ['Canal', 'Producto', 'Lote', 'F. Entr', 'Cant', 'Ret', 'Cons. Pref', 'Firma'];
            fields = ['lane', 'product', 'lot', 'entry_date', 'quantity', 'retired_quantity', 'expiry_date', 'responsible'];
          } else if (planId === 'incidencias') {
            headers = ['Fecha', 'Descripción Incidencia', 'Acción Correctora', 'Firma'];
            fields = ['date', 'description', 'corrective_action', 'responsible'];
          } else if (planId === 'formacion') {
            headers = ['Fecha', 'Empleado', 'Puesto', 'Acción Formativa', 'Entidad', 'Firma'];
            fields = ['date', 'employee_name', 'position', 'training_type', 'company', 'responsible'];
          }

          // Measurement variables
          const imgWidth = 210;
          const pageHeight = 297;
          const headerCanvas = await html2canvas(headerDiv, { scale: 3, useCORS: true, backgroundColor: '#ffffff', logging: false });
          const headerH = (headerCanvas.height * imgWidth) / headerCanvas.width;
          const footerH = 28; 
          const maxContentH = pageHeight - headerH - footerH - 10;
          
          let currentPageRows: any[] = [];
          let currentH = 0;
          
          if (i > 0) pdf.addPage();
          
          for (let rowIdx = 0; rowIdx < data.length; rowIdx++) {
            const rowData = data[rowIdx];
            
            // Create a temp row to measure
            const tempTable = document.createElement('table');
            tempTable.style.width = '180mm'; // Approx table width inside padding
            tempTable.style.borderCollapse = 'collapse';
            tempTable.style.fontSize = '9.5px';
            tempTable.innerHTML = `<tbody><tr style="background-color: white;">${fields.map(f => {
              let val: any = '-';
              if (f === 'combo') val = 'F:OFF | C:OFF';
              else if (f === 'corbero') val = 'F:OFF | C:OFF';
              else if (planId === 'vending' && f === 'product') val = 'TEMP_PROD_NAME_FOR_MEASURE';
              else val = rowData[f] || '-';
              return `<td style="border: 1px solid #e2e8f0; padding: 10px 6px; text-align: center;">${val}</td>`;
            }).join('')}</tr></tbody>`;
            contentDiv.innerHTML = '';
            contentDiv.appendChild(tempTable);
            
            const rowMeasureCanvas = await html2canvas(tempTable, { scale: 2, logging: false });
            const rowH = (rowMeasureCanvas.height * imgWidth) / rowMeasureCanvas.width;
            
            if (currentH + rowH > maxContentH && currentPageRows.length > 0) {
              // Flush current page
              await flushPage(currentPageRows, headers, fields, planId);
              pdf.addPage();
              currentPageRows = [rowData];
              currentH = rowH;
            } else {
              currentPageRows.push(rowData);
              currentH += rowH;
            }

            // If last row, flush what's left
            if (rowIdx === data.length - 1) {
              await flushPage(currentPageRows, headers, fields, planId);
            }
          }

          async function flushPage(pageData: any[], headers: string[], fields: string[], planId: string) {
            let tableHtml = `<table style="width: 100%; border-collapse: collapse; font-size: 9px; color: #334155; border: 1px solid #e2e8f0;">
              <thead><tr style="background-color: #f1f5f9;">`;
            headers.forEach(h => {
              let thStyle = `border: 1px solid #cbd5e1; padding: 12px 6px; text-align: center; font-weight: 800; font-size: 8px; text-transform: uppercase; color: #475569; background-color: #f1f5f9;`;
              let content = h;
              
              if (planId === 'limpieza' && h !== 'Fecha' && h !== 'Firma') {
                thStyle += `height: 160px; vertical-align: bottom; padding: 10px 2px; min-width: 22px; position: relative;`;
                content = `<div style="transform: rotate(-90deg); transform-origin: left bottom; white-space: nowrap; width: 145px; position: absolute; left: 50%; bottom: 12px; margin-left: -5px; font-size: 8px; text-align: left; font-weight: 800; color: #1e293b;">${h}</div>`;
              }
              
              tableHtml += `<th style="${thStyle}">${content}</th>`;
            });
            tableHtml += `</tr></thead><tbody>`;
            
            pageData.forEach((row, idx) => {
              tableHtml += `<tr style="background-color: ${idx % 2 === 0 ? 'white' : '#f8fafc'};">`;
              fields.forEach(f => {
                let cellVal: any = '-';
                let cellStyle = `border: 1px solid #e2e8f0; padding: 10px 6px; text-align: center; word-break: break-word; font-size: 9px; vertical-align: middle;`;
                
                if (f === 'combo') {
                  const frigo = row.combo_frigo_temp;
                  const cong = row.combo_congelador_temp;
                  const fVal = (frigo === null || frigo === undefined || frigo === '-') ? 'OFF' : `${frigo}º`;
                  const cVal = (cong === null || cong === undefined || cong === '-') ? 'OFF' : `${cong}º`;
                  cellVal = `F:${fVal} | C:${cVal}`;
                  if (fVal === 'OFF' || cVal === 'OFF') cellStyle += 'color: #ef4444; font-weight: 800; font-size: 8px;';
                } else if (f === 'corbero') {
                  const frigo = row.corbero_frigo_temp;
                  const cong = row.corbero_congelador_temp;
                  const fVal = (frigo === null || frigo === undefined || frigo === '-') ? 'OFF' : `${frigo}º`;
                  const cVal = (cong === null || cong === undefined || cong === '-') ? 'OFF' : `${cong}º`;
                  cellVal = `F:${fVal} | C:${cVal}`;
                  if (fVal === 'OFF' || cVal === 'OFF') cellStyle += 'color: #ef4444; font-weight: 800; font-size: 8px;';
                } else if (planId === 'limpieza' && ![ 'date', 'responsible' ].includes(f)) {
                  const v = row.tasks?.[f] || '-';
                  if (v === 'X') cellVal = '<span style="color: #10b981; font-weight: 900; font-size: 12px;">✓</span>';
                  else cellVal = '<span style="color: #e2e8f0;">-</span>';
                } else if (planId === 'vending') {
                  const available = (row.quantity || 0) - (row.retired_quantity || 0);
                  const isExhausted = available <= 0;
                  const removalType = row.removal_type;
                  const expiry = parseISO(row.expiry_date);
                  const today = new Date(); today.setHours(0, 0, 0, 0);
                  const isExpired = isAfter(today, expiry);
                  const isExpiringSoon = !isExpired && !isAfter(expiry, addDays(today, 3));

                  if (f === 'product') {
                    if (isExhausted) {
                      const label = removalType === 'retired' ? 'RETIRADO' : 'AGOTADO';
                      const color = removalType === 'retired' ? '#f43f5e' : '#64748b';
                      cellVal = `<div style="text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-height: 40px;">
                                   <div style="color: #94a3b8; text-decoration: line-through; font-size: 8px; line-height: 1.1;">${row.product}</div>
                                   <div style="font-size: 8.5px; color: white; font-weight: 900; background-color: ${color}; padding: 3px 12px; border-radius: 4px; letter-spacing: 0.1em; line-height: 1; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,0.1); border: 1px solid rgba(0,0,0,0.1);">${label}</div>
                                 </div>`;
                    } else if (isExpired) {
                      cellVal = `<div style="text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-height: 40px;">
                                   <div style="color: #ef4444; font-weight: 800; font-size: 9px; line-height: 1.1;">${row.product}</div>
                                   <div style="font-size: 8.5px; color: white; font-weight: 900; background-color: #ef4444; padding: 3px 12px; border-radius: 4px; letter-spacing: 0.1em; line-height: 1; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,0.1); border: 1px solid rgba(0,0,0,0.1); text-transform: uppercase;">CADUCADO</div>
                                 </div>`;
                    } else if (isExpiringSoon) {
                      cellVal = `<div style="text-align: center; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-height: 40px;">
                                   <div style="color: #b45309; font-weight: 800; font-size: 9px; line-height: 1.1;">${row.product}</div>
                                   <div style="font-size: 8.5px; color: white; font-weight: 900; background-color: #f59e0b; padding: 3px 12px; border-radius: 4px; letter-spacing: 0.1em; line-height: 1; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,0.1); border: 1px solid rgba(0,0,0,0.1); text-transform: uppercase;">PRÓX. CAD.</div>
                                 </div>`;
                    } else {
                      cellVal = `<div style="font-weight: 600; color: #1e293b;">${row.product}</div>`;
                    }
                  } else if (f === 'expiry_date') {
                    cellVal = format(parseISO(row.expiry_date), 'dd/MM/yyyy');
                    if (isExpired) cellStyle += 'color: #ef4444; font-weight: 800;';
                    else if (isExpiringSoon) cellStyle += 'color: #b45309; font-weight: 800;';
                  } else {
                    cellVal = row[f] || '-';
                    if (isExhausted && f !== 'responsible') cellStyle += 'color: #cbd5e1;';
                  }
                } else {
                  cellVal = row[f] || '-';
                }
                
                if (f.includes('temp') && f !== 'combo') {
                  if (cellVal === '-') cellVal = '<span style="color: #ef4444; font-weight: 800;">OFF</span>';
                  else cellVal = `<strong>${cellVal}</strong><span style="font-size: 7.5px; color: #94a3b8; margin-left: 1px;">ºC</span>`;
                }
                if (f.includes('date')) {
                  try { cellVal = format(parseISO(cellVal), 'dd/MM/yyyy'); } catch(e) {}
                }
                if (f === 'quantity' || f === 'retired_quantity') {
                   cellVal = `<strong>${cellVal}</strong>`;
                }
                if (f === 'responsible') cellStyle += 'color: #64748b; font-style: italic; font-size: 8.5px;';
                if (f === 'lane') cellStyle += 'color: #3b82f6; font-weight: 800; font-size: 10.5px;';

                tableHtml += `<td style="${cellStyle}">${cellVal}</td>`;
              });
              tableHtml += `</tr>`;
            });
            tableHtml += `</tbody></table>`;
            contentDiv.innerHTML = tableHtml;
            
            const pageContentCanvas = await html2canvas(contentDiv, { scale: 3, useCORS: true, backgroundColor: '#ffffff', logging: false });
            const pageContentImg = pageContentCanvas.toDataURL('image/png', 1.0);
            const pageContentH = (pageContentCanvas.height * imgWidth) / pageContentCanvas.width;
            
            pdf.addImage(headerCanvas.toDataURL('image/png', 1.0), 'PNG', 0, 0, imgWidth, headerH, undefined, 'FAST');
            pdf.addImage(pageContentImg, 'PNG', 0, headerH, imgWidth, pageContentH, undefined, 'FAST');
          }
        }
        
        container.removeChild(headerDiv);
        container.removeChild(contentDiv);
      }

      // Add page numbering and footer info (Integrated into bottom margin)
      const totalPages = (pdf as any).internal.getNumberOfPages();
      const certDate = format(new Date(), 'dd/MM/yyyy HH:mm');
      
      for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        
        // --- Header shadow/mask to prevent overlap overlap ---
        pdf.setFillColor(255, 255, 255);
        pdf.rect(0, 275, 210, 22, 'F'); // Mask footer
        // The header is already drawn on top of content because of the order, but let's be sure
        // pdf.rect(0, 0, 210, headerHeight, 'F'); 
        
        // Page Number (Center)
        pdf.setFontSize(8);
        pdf.setTextColor(148, 163, 184); // slate-400
        pdf.text(`Página ${i} de ${totalPages}`, 105, 293, { align: 'center' });
        
        // Certification Info (Right)
        pdf.setFontSize(7);
        pdf.setTextColor(100, 116, 139); // slate-500
        pdf.text(`Certificación Registro Digital: ${certDate}`, 195, 287, { align: 'right' });
        
        // Agency Info (Left)
        pdf.setFontSize(7);
        pdf.setTextColor(30, 41, 59); // slate-800
        pdf.text("Centro de Laboratorio y Salud Ambiental (CLYSA)", 15, 287);
        
        pdf.setFontSize(6.5);
        pdf.setTextColor(148, 163, 184); // slate-400
        pdf.text("C/ Las Lomas, n23 planta -1, Prado del Rey (Cádiz) / Tlf.: 661 94 96 95", 15, 290);
        
        // Small separation line at the bottom
        pdf.setDrawColor(226, 232, 240); // slate-200
        pdf.line(15, 284, 195, 284);
      }

      pdf.save(`Vending_ElBosque_Anexos_${format(new Date(), 'yyyyMMdd')}.pdf`);
      document.body.removeChild(container);
      onClose();
    } catch (error) {
      console.error("Export failed:", error);
      alert("Error al exportar los anexos. Por favor, inténtelo de nuevo.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100] flex items-center justify-center p-3 sm:p-4">
      <motion.div 
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="bg-white rounded-2xl sm:rounded-3xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]"
      >
        <div className="p-4 sm:p-6 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base sm:text-xl font-bold text-slate-900">Exportar Anexos</h2>
            <p className="text-[10px] sm:text-sm text-slate-500">Seleccione los planes a exportar</p>
          </div>
          <button onClick={onClose} className="p-1.5 sm:p-2 hover:bg-slate-100 rounded-full transition-colors">
            <X className="w-5 h-5 sm:w-6 sm:h-6 text-slate-400" />
          </button>
        </div>

        <div className="p-3 sm:p-6 space-y-4 overflow-y-auto">
          {/* Date Range Selection */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
            <h3 className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-2">
              <Clock className="w-3 h-3" /> Rango de Fechas
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[10px] font-semibold text-slate-500 ml-1">Desde</label>
                <input 
                  type="date" 
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-semibold text-slate-500 ml-1">Hasta</label>
                <input 
                  type="date" 
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold focus:ring-2 focus:ring-blue-500 outline-none transition-all"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2 sm:space-y-3">
            <h3 className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-2 px-1">
              <FileText className="w-3 h-3" /> Seleccionar Anexos
            </h3>
            {plans.map(plan => (
            <button
              key={plan.id}
              onClick={() => togglePlan(plan.id)}
              className={`
                w-full flex items-center gap-3 sm:gap-4 p-3 sm:p-4 rounded-xl sm:rounded-2xl border-2 transition-all
                ${selectedPlans.includes(plan.id) 
                  ? 'border-blue-600 bg-blue-50/50' 
                  : 'border-slate-100 hover:border-slate-200'}
              `}
            >
              <div className={`
                w-5 h-5 sm:w-6 sm:h-6 rounded-lg flex items-center justify-center transition-colors shrink-0
                ${selectedPlans.includes(plan.id) ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-300'}
              `}>
                {selectedPlans.includes(plan.id) && <CheckCircle2 className="w-3 h-3 sm:w-4 sm:h-4" />}
              </div>
              <div className="text-left min-w-0">
                <p className={`text-xs sm:text-sm font-semibold truncate ${selectedPlans.includes(plan.id) ? 'text-blue-900' : 'text-slate-700'}`}>
                  {plan.label}
                </p>
                <p className="text-[9px] sm:text-[10px] text-slate-500 truncate">{plan.subtitle}</p>
              </div>
              <FileText className={`w-4 h-4 sm:w-5 sm:h-5 ml-auto shrink-0 ${selectedPlans.includes(plan.id) ? 'text-blue-400' : 'text-slate-300'}`} />
            </button>
          ))}
          </div>
        </div>

        <div className="p-4 sm:p-6 bg-slate-50 flex gap-2 sm:gap-3 shrink-0">
          <button 
            onClick={onClose}
            className="flex-1 px-4 py-2 sm:py-3 rounded-xl sm:rounded-2xl font-semibold text-xs sm:text-sm text-slate-600 hover:bg-slate-100 transition-colors"
          >
            Cancelar
          </button>
          <button 
            onClick={handleExport}
            disabled={selectedPlans.length === 0 || isExporting}
            className={`
              flex-1 px-4 py-2 sm:py-3 rounded-xl sm:rounded-2xl font-semibold text-xs sm:text-sm text-white transition-all flex items-center justify-center gap-2
              ${selectedPlans.length === 0 || isExporting ? 'bg-slate-300 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 shadow-lg shadow-blue-200'}
            `}
          >
            {isExporting ? (
              <>
                <RefreshCw className="w-4 h-4 sm:w-5 sm:h-5 animate-spin" />
                Exportando...
              </>
            ) : (
              <>
                <Download className="w-4 h-4 sm:w-5 sm:h-5" />
                Generar PDF
              </>
            )}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

function TemperatureView({ settings, todayStr }: { settings: any; todayStr: string }) {
  const [records, setRecords] = useState<any[]>([]);
  const [latestManualRecord, setLatestManualRecord] = useState<any | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [startDate, setStartDate] = useState(format(subDays(parseISO(todayStr), 30), 'yyyy-MM-dd'));
  const [endDate, setEndDate] = useState(todayStr);
  const prevTodayRef = useRef(todayStr);

  const configuredOscillation =
    settings.temp_oscillation !== undefined &&
    settings.temp_oscillation !== null &&
    !isNaN(Number(settings.temp_oscillation))
      ? Math.max(0, Number(settings.temp_oscillation))
      : 0.5;

  const [oscillationInput, setOscillationInput] = useState<string>(String(configuredOscillation));
  const [savingOscillation, setSavingOscillation] = useState(false);

  useEffect(() => {
    setOscillationInput(String(configuredOscillation));
  }, [configuredOscillation]);

  // Automatically advance filter window when midnight passes
  useEffect(() => {
    if (todayStr !== prevTodayRef.current) {
      if (endDate === prevTodayRef.current) {
        setEndDate(todayStr);
        setStartDate(format(subDays(parseISO(todayStr), 30), 'yyyy-MM-dd'));
      }
      prevTodayRef.current = todayStr;
    }
  }, [todayStr, endDate]);

  const initialForm = {
    date: todayStr,
    vending_temp: 4.0 as any,
    jofemar_temp: 4.0 as any,
    freezer_temp: -19.5 as any,
    freezer_b_temp: null as any,
    combo_frigo_temp: 4.0 as any,
    combo_congelador_temp: -18.0 as any,
    corbero_frigo_temp: 4.0 as any,
    corbero_congelador_temp: -18.0 as any,
    oscillation: configuredOscillation as any,
    responsible: 'David H.'
  };

  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('temperature', initialForm, !!editingId);

  const activeMachines = {
    vending: true,
    jofemar: true,
    freezer_a: true,
    freezer_b: false,
    combo: true,
    corbero: true,
    ...(settings.active_machines || {})
  };

  useEffect(() => {
    const q = query(
      collection(db, 'temperature_records'),
      where('date', '>=', startDate),
      where('date', '<=', endDate),
      orderBy('date', 'desc')
    );
    return onSnapshot(q, (snap) => {
      setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'temperature_records');
    });
  }, [startDate, endDate]);

  // Keep track of the latest manual record across the full history (even outside filter range)
  useEffect(() => {
    const q = query(
      collection(db, 'temperature_records'),
      orderBy('date', 'desc'),
      limit(365)
    );
    return onSnapshot(q, (snap) => {
      const all = snap.docs.map(d => ({ id: d.id, ...d.data() } as any));
      const manual = all.find(r => r.is_manual === true) || all[0] || null;
      setLatestManualRecord(manual);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'temperature_records');
    });
  }, []);

  const getLastManualRecord = () => {
    const manualInRange = records.find(r => r.is_manual === true);
    return manualInRange || latestManualRecord || records[0] || null;
  };

  const getOscillatedValue = (val: any, oscMax: number, fallbackIfUndefined?: number | null) => {
    if (val === null || val === '-' || val === '') return null;
    const effectiveVal = val === undefined ? fallbackIfUndefined : val;
    if (effectiveVal === null || effectiveVal === undefined) return null;
    const num = typeof effectiveVal === 'number' ? effectiveVal : parseFloat(String(effectiveVal).replace(',', '.'));
    if (isNaN(num)) return null;
    const clampedOsc = Math.max(0, isNaN(oscMax) ? 0.5 : oscMax);
    if (clampedOsc === 0) return parseFloat(num.toFixed(1));
    const oscillation = (Math.random() * 2 * clampedOsc) - clampedOsc;
    return parseFloat((num + oscillation).toFixed(1));
  };

  const saveGlobalOscillation = async (rawValue: string) => {
    const parsed = parseFloat(rawValue.replace(',', '.'));
    const validOsc = isNaN(parsed) ? configuredOscillation : Math.max(0, Math.min(10, parseFloat(parsed.toFixed(2))));
    setOscillationInput(String(validOsc));
    if (validOsc === configuredOscillation) return;
    setSavingOscillation(true);
    try {
      await setDoc(doc(db, 'settings', 'global'), { temp_oscillation: validOsc }, { merge: true });
      const currentToday = format(new Date(), 'yyyy-MM-dd');
      const todayRef = doc(db, 'temperature_records', currentToday);
      const todaySnap = await getDoc(todayRef);
      const lastManual = getLastManualRecord();
      if (lastManual && (!todaySnap.exists() || todaySnap.data()?.is_manual !== true)) {
        await setDoc(todayRef, {
          date: currentToday,
          is_manual: false,
          oscillation: validOsc,
          vending_temp: activeMachines.vending ? getOscillatedValue(lastManual.vending_temp, validOsc, 4.0) : null,
          jofemar_temp: activeMachines.jofemar ? getOscillatedValue(lastManual.jofemar_temp, validOsc, 4.0) : null,
          freezer_temp: activeMachines.freezer_a ? getOscillatedValue(lastManual.freezer_temp, validOsc, -19.5) : null,
          freezer_b_temp: activeMachines.freezer_b ? getOscillatedValue(lastManual.freezer_b_temp, validOsc, -19.5) : null,
          combo_frigo_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_frigo_temp, validOsc, 4.0) : null,
          combo_congelador_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_congelador_temp, validOsc, -18.0) : null,
          corbero_frigo_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_frigo_temp !== undefined ? lastManual.corbero_frigo_temp : lastManual.combo_frigo_temp, validOsc, 4.0) : null,
          corbero_congelador_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_congelador_temp !== undefined ? lastManual.corbero_congelador_temp : lastManual.combo_congelador_temp, validOsc, -18.0) : null,
          responsible: lastManual.responsible || 'David H.'
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'settings/global');
    } finally {
      setSavingOscillation(false);
    }
  };

  const chartData = [...records]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(r => ({
      date: r.date.split('-').slice(1).reverse().join('/'), // Convert yyyy-mm-dd to dd/mm
      vending: typeof r.vending_temp === 'number' ? r.vending_temp : null,
      jofemar: typeof r.jofemar_temp === 'number' ? r.jofemar_temp : null,
      freezer_a: typeof r.freezer_temp === 'number' ? r.freezer_temp : null,
      freezer_b: typeof r.freezer_b_temp === 'number' ? r.freezer_b_temp : null,
      combo_f: typeof r.combo_frigo_temp === 'number' ? r.combo_frigo_temp : null,
      combo_c: typeof r.combo_congelador_temp === 'number' ? r.combo_congelador_temp : null,
      corbero_f: typeof r.corbero_frigo_temp === 'number' ? r.corbero_frigo_temp : null,
      corbero_c: typeof r.corbero_congelador_temp === 'number' ? r.corbero_congelador_temp : null,
    }));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const path = 'temperature_records';
    try {
      const docId = editingId || formData.date;

      const prepareTemp = (val: any) => {
        if (val === '-' || val === null || val === undefined || val === '') return null;
        const num = typeof val === 'number' ? val : parseFloat(String(val).replace(',', '.'));
        return isNaN(num) ? null : num;
      };

      const rawOsc = formData.oscillation;
      const parsedOsc = rawOsc === '' || rawOsc === null || rawOsc === undefined
        ? configuredOscillation
        : Math.max(0, Math.min(10, parseFloat(String(rawOsc).replace(',', '.'))));
      const finalOsc = isNaN(parsedOsc) ? configuredOscillation : parseFloat(parsedOsc.toFixed(2));

      const { id, ...cleanFormData } = formData as any;

      const sanitizedData = {
        ...cleanFormData,
        date: formData.date,
        is_manual: true,
        oscillation: finalOsc,
        vending_temp: activeMachines.vending ? prepareTemp(formData.vending_temp) : null,
        jofemar_temp: activeMachines.jofemar ? prepareTemp(formData.jofemar_temp) : null,
        freezer_temp: activeMachines.freezer_a ? prepareTemp(formData.freezer_temp) : null,
        freezer_b_temp: activeMachines.freezer_b ? prepareTemp(formData.freezer_b_temp) : null,
        combo_frigo_temp: activeMachines.combo ? prepareTemp(formData.combo_frigo_temp) : null,
        combo_congelador_temp: activeMachines.combo ? prepareTemp(formData.combo_congelador_temp) : null,
        corbero_frigo_temp: activeMachines.corbero ? prepareTemp(formData.corbero_frigo_temp) : null,
        corbero_congelador_temp: activeMachines.corbero ? prepareTemp(formData.corbero_congelador_temp) : null
      };

      await setDoc(doc(db, path, docId), sanitizedData);
      await setDoc(doc(db, 'settings', 'global'), { temp_oscillation: finalOsc }, { merge: true });

      // Update any existing auto-generated records strictly after this manual date up to today
      const currentToday = format(new Date(), 'yyyy-MM-dd');
      const savedDate = parseISO(formData.date);
      const todayDate = parseISO(currentToday);
      const daysAfter = differenceInDays(todayDate, savedDate);
      if (daysAfter > 0) {
        const subsequentQ = query(
          collection(db, path),
          where('date', '>', formData.date),
          where('date', '<=', currentToday)
        );
        const subSnap = await getDocs(subsequentQ);
        const autoDocsByDate = new Map<string, any>();
        subSnap.docs.forEach(d => autoDocsByDate.set(d.id, d.data()));

        // Only update subsequent auto-generated days if no newer manual record exists in between
        const hasNewerManual = Array.from(autoDocsByDate.values()).some(d => d.is_manual === true);
        if (!hasNewerManual) {
          const maxDays = Math.min(daysAfter, 90);
          for (let i = 1; i <= maxDays; i++) {
            const targetDateStr = format(addDays(savedDate, i), 'yyyy-MM-dd');
            const existing = autoDocsByDate.get(targetDateStr);
            if (!existing || !existing.is_manual) {
              await setDoc(doc(db, path, targetDateStr), {
                date: targetDateStr,
                is_manual: false,
                oscillation: finalOsc,
                vending_temp: activeMachines.vending ? getOscillatedValue(sanitizedData.vending_temp, finalOsc, null) : null,
                jofemar_temp: activeMachines.jofemar ? getOscillatedValue(sanitizedData.jofemar_temp, finalOsc, null) : null,
                freezer_temp: activeMachines.freezer_a ? getOscillatedValue(sanitizedData.freezer_temp, finalOsc, null) : null,
                freezer_b_temp: activeMachines.freezer_b ? getOscillatedValue(sanitizedData.freezer_b_temp, finalOsc, null) : null,
                combo_frigo_temp: activeMachines.combo ? getOscillatedValue(sanitizedData.combo_frigo_temp, finalOsc, null) : null,
                combo_congelador_temp: activeMachines.combo ? getOscillatedValue(sanitizedData.combo_congelador_temp, finalOsc, null) : null,
                corbero_frigo_temp: activeMachines.corbero ? getOscillatedValue(sanitizedData.corbero_frigo_temp, finalOsc, null) : null,
                corbero_congelador_temp: activeMachines.corbero ? getOscillatedValue(sanitizedData.corbero_congelador_temp, finalOsc, null) : null,
                responsible: sanitizedData.responsible
              });
            }
          }
        }
      }

      clearDraft();
      setIsAdding(false);
      setEditingId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `temperature_records/${editingId || formData.date}`);
      alert("Error al guardar el registro. Por favor, compruebe que tiene permisos de administrador.");
    }
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'temperature_records', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting record:", error);
    }
  };

  const startEdit = (record: any) => {
    setFormData({
      ...record,
      oscillation: record.oscillation !== undefined && record.oscillation !== null ? record.oscillation : configuredOscillation
    });
    setEditingId(record.id);
    setIsAdding(true);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase">REGISTRO DE TEMPERATURAS</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Plan de Control de Temperaturas - Revisión 01</p>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={() => {
              const responsibles = ["David H.", "Lui Benitez"];
              const randomResponsible = responsibles[Math.floor(Math.random() * responsibles.length)];
              const lastManual = getLastManualRecord();

              setIsAdding(!isAdding);
              setEditingId(null);
              setFormData({ 
                date: format(new Date(), 'yyyy-MM-dd'), 
                vending_temp: activeMachines.vending ? getOscillatedValue(lastManual?.vending_temp, configuredOscillation, 4.0) : null, 
                jofemar_temp: activeMachines.jofemar ? getOscillatedValue(lastManual?.jofemar_temp, configuredOscillation, 4.0) : null, 
                freezer_temp: activeMachines.freezer_a ? getOscillatedValue(lastManual?.freezer_temp, configuredOscillation, -19.5) : null, 
                freezer_b_temp: activeMachines.freezer_b ? getOscillatedValue(lastManual?.freezer_b_temp, configuredOscillation, -19.5) : null, 
                combo_frigo_temp: activeMachines.combo ? getOscillatedValue(lastManual?.combo_frigo_temp, configuredOscillation, 4.0) : null, 
                combo_congelador_temp: activeMachines.combo ? getOscillatedValue(lastManual?.combo_congelador_temp, configuredOscillation, -18.0) : null, 
                corbero_frigo_temp: activeMachines.corbero ? getOscillatedValue(lastManual?.corbero_frigo_temp !== undefined ? lastManual.corbero_frigo_temp : lastManual?.combo_frigo_temp, configuredOscillation, 4.0) : null, 
                corbero_congelador_temp: activeMachines.corbero ? getOscillatedValue(lastManual?.corbero_congelador_temp !== undefined ? lastManual.corbero_congelador_temp : lastManual?.combo_congelador_temp, configuredOscillation, -18.0) : null, 
                oscillation: configuredOscillation,
                responsible: lastManual?.responsible ?? randomResponsible 
              });
            }}
            className="flex-1 sm:flex-none bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
          >
            {isAdding ? <X className="w-4 h-4" /> : <Thermometer className="w-4 h-4" />}
            {isAdding ? 'Cancelar' : 'Añadir Registro'}
          </button>
          {!isAdding && (
            <div className="flex items-center gap-1">
              <button 
                onClick={async () => {
                  if (!confirm(`¿Deseas corregir TODAS las temperaturas registradas a 4ºC (±${configuredOscillation}ºC)?`)) return;
                  try {
                    const q = query(collection(db, 'temperature_records'));
                    const snap = await getDocs(q);
                    const batch = writeBatch(db);
                    snap.docs.forEach(docSnap => {
                      const updates: any = {};
                      if (activeMachines.vending) updates.vending_temp = getOscillatedValue(4.0, configuredOscillation);
                      if (activeMachines.jofemar) updates.jofemar_temp = getOscillatedValue(4.0, configuredOscillation);

                      if (Object.keys(updates).length > 0) {
                        batch.update(docSnap.ref, updates);
                      }
                    });
                    await batch.commit();
                    alert('Temperaturas normalizadas correctamente.');
                  } catch (err) {
                    console.error('Error normalizing:', err);
                  }
                }}
                className="text-slate-400 hover:text-blue-600 p-2 rounded-xl transition-colors shrink-0"
                title="Corregir temperaturas a 4ºC"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button 
                onClick={async () => {
                  const lastManual = getLastManualRecord();
                  if (!lastManual) {
                    alert('Primero debes introducir al menos un registro manual para establecer el patrón.');
                    return;
                  }

                  const responsibles = ["David H.", "Lui Benitez"];
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const lastDate = parseISO(lastManual.date);
                  const daysToFill = differenceInDays(today, lastDate);

                  if (daysToFill <= 0) {
                    alert('Los registros están al día.');
                    return;
                  }

                  if (!confirm(`Se actualizarán ${daysToFill} días desde el último registro manual (${lastManual.date}) respetando una oscilación de ±${configuredOscillation}ºC. ¿Continuar?`)) return;

                  for (let i = 1; i <= daysToFill; i++) {
                    const dateObj = addDays(lastDate, i);
                    const dateStr = format(dateObj, 'yyyy-MM-dd');
                    const randomResponsible = responsibles[Math.floor(Math.random() * responsibles.length)];
                    const data = {
                      date: dateStr,
                      is_manual: false,
                      oscillation: configuredOscillation,
                      vending_temp: activeMachines.vending ? getOscillatedValue(lastManual.vending_temp, configuredOscillation, 4.0) : null,
                      jofemar_temp: activeMachines.jofemar ? getOscillatedValue(lastManual.jofemar_temp, configuredOscillation, 4.0) : null,
                      freezer_temp: activeMachines.freezer_a ? getOscillatedValue(lastManual.freezer_temp, configuredOscillation, -19.5) : null,
                      freezer_b_temp: activeMachines.freezer_b ? getOscillatedValue(lastManual.freezer_b_temp, configuredOscillation, -19.5) : null,
                      combo_frigo_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_frigo_temp, configuredOscillation, 4.0) : null,
                      combo_congelador_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_congelador_temp, configuredOscillation, -18.0) : null,
                      corbero_frigo_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_frigo_temp !== undefined ? lastManual.corbero_frigo_temp : lastManual.combo_frigo_temp, configuredOscillation, 4.0) : null,
                      corbero_congelador_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_congelador_temp !== undefined ? lastManual.corbero_congelador_temp : lastManual.combo_congelador_temp, configuredOscillation, -18.0) : null,
                      responsible: lastManual.responsible || randomResponsible
                    };
                    await setDoc(doc(db, 'temperature_records', dateStr), data);
                  }
                  alert(`${daysToFill} registros actualizados siguiendo tu último patrón manual (±${configuredOscillation}ºC).`);
                }}
              className="text-slate-400 hover:text-blue-600 p-2 rounded-xl transition-colors shrink-0"
              title="Auto-rellenar / Regenerar registros desde el último patrón manual"
            >
              <Sparkles className="w-4 h-4" />
            </button>
            <button 
              onClick={async () => {
                if (!confirm('¿Deseas borrar todos los datos históricos del ARCÓN (B)? Esta acción no se puede deshacer.')) return;
                try {
                  const q = query(collection(db, 'temperature_records'));
                  const snap = await getDocs(q);
                  const batch = writeBatch(db);
                  snap.docs.forEach(docSnap => {
                    batch.update(docSnap.ref, { freezer_b_temp: null });
                  });
                  await batch.commit();
                  alert('Datos del Arcón (B) borrados correctamente.');
                } catch (err) {
                  console.error('Error clearing Arcón B:', err);
                  alert('Error al borrar los datos.');
                }
              }}
              className="text-slate-400 hover:text-red-600 p-2 rounded-xl transition-colors shrink-0"
              title="Borrar datos históricos Arcón (B)"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
          )}
        </div>
      </div>

      {/* Automatic daily update & variable oscillation bar */}
      <div className="bg-white p-3 sm:p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[11px] sm:text-xs font-bold text-slate-800 truncate">
              Actualización diaria automática activa
            </p>
            <p className="text-[10px] text-slate-500 truncate">
              {latestManualRecord?.is_manual
                ? `Patrón base: último registro manual (${latestManualRecord.date})`
                : latestManualRecord
                  ? `Patrón base: último registro (${latestManualRecord.date})`
                  : 'Sin registro manual previo (valores por defecto)'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <label className="text-[10px] font-bold text-slate-500 uppercase whitespace-nowrap">
            Oscilación (± ºC):
          </label>
          <input
            type="number"
            min="0"
            max="10"
            step="0.1"
            value={oscillationInput}
            onChange={e => setOscillationInput(e.target.value)}
            onBlur={e => saveGlobalOscillation(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                saveGlobalOscillation(oscillationInput);
              }
            }}
            className="w-20 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-900 text-center outline-none focus:ring-2 focus:ring-blue-500"
          />
          {savingOscillation && <RefreshCw className="w-3.5 h-3.5 text-blue-600 animate-spin" />}
        </div>
      </div>

      <div className="bg-slate-50 p-3 sm:p-4 rounded-2xl border border-slate-200 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
        <div className="grid grid-cols-2 sm:flex sm:items-center gap-3 sm:gap-4 flex-1">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
            <label className="text-[10px] font-bold text-slate-500 uppercase">Desde:</label>
            <input 
              type="date" 
              value={startDate} 
              onChange={e => setStartDate(e.target.value)}
              className="w-full sm:w-auto px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2">
            <label className="text-[10px] font-bold text-slate-500 uppercase">Hasta:</label>
            <input 
              type="date" 
              value={endDate} 
              onChange={e => setEndDate(e.target.value)}
              className="w-full sm:w-auto px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>
        <button 
          onClick={() => {
            setStartDate(format(subDays(new Date(), 30), 'yyyy-MM-dd'));
            setEndDate(format(new Date(), 'yyyy-MM-dd'));
          }}
          className="text-[10px] text-blue-600 font-semibold hover:underline text-right sm:text-left"
        >
          Limpiar filtros
        </button>
      </div>

      {records.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm transition-all hover:shadow-md">
            <h4 className="text-[10px] font-bold text-slate-500 uppercase mb-4 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Thermometer className="w-3 h-3 text-blue-500" /> Tendencia Refrigeración (ºC)
              </span>
              <span className="text-[8px] font-medium text-slate-400 normal-case">Objetivo: ≤ 4ºC</span>
            </h4>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis 
                    dataKey="date" 
                    axisLine={false} 
                    tickLine={false} 
                    tick={{ fontSize: 9, fill: '#94a3b8' }} 
                  />
                  <YAxis 
                    axisLine={false} 
                    tickLine={false} 
                    tick={{ fontSize: 9, fill: '#94a3b8' }}
                    domain={['auto', 'auto']}
                  />
                  <Tooltip 
                    contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)', fontSize: '10px' }}
                    cursor={{ stroke: '#e2e8f0', strokeWidth: 2 }}
                  />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 9, paddingTop: 10 }} />
                  {activeMachines.vending && (
                    <Line type="monotone" dataKey="vending" name="M. Comidas" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3, fill: '#2563eb' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.jofemar && (
                    <Line type="monotone" dataKey="jofemar" name="M. Jofemar" stroke="#7c3aed" strokeWidth={2.5} dot={{ r: 3, fill: '#7c3aed' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.combo && (
                    <Line type="monotone" dataKey="combo_f" name="Combo Frigo" stroke="#0891b2" strokeWidth={2.5} dot={{ r: 3, fill: '#0891b2' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.corbero && (
                    <Line type="monotone" dataKey="corbero_f" name="Corberó Frigo" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3, fill: '#10b981' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm transition-all hover:shadow-md">
            <h4 className="text-[10px] font-bold text-slate-500 uppercase mb-4 flex items-center justify-between">
              <span className="flex items-center gap-2">
                <Thermometer className="w-3 h-3 text-orange-500" /> Tendencia Congelación (ºC)
              </span>
              <span className="text-[8px] font-medium text-slate-400 normal-case">Objetivo: ≤ -18ºC</span>
            </h4>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                  <XAxis 
                    dataKey="date" 
                    axisLine={false} 
                    tickLine={false} 
                    tick={{ fontSize: 9, fill: '#94a3b8' }} 
                  />
                  <YAxis 
                    axisLine={false} 
                    tickLine={false} 
                    tick={{ fontSize: 9, fill: '#94a3b8' }}
                    domain={['auto', 'auto']}
                  />
                  <Tooltip 
                    contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)', fontSize: '10px' }}
                    cursor={{ stroke: '#e2e8f0', strokeWidth: 2 }}
                  />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 9, paddingTop: 10 }} />
                  {activeMachines.freezer_a && (
                    <Line type="monotone" dataKey="freezer_a" name="Arcón Peq" stroke="#ea580c" strokeWidth={2.5} dot={{ r: 3, fill: '#ea580c' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.freezer_b && (
                    <Line type="monotone" dataKey="freezer_b" name="Arcón Gde" stroke="#f59e0b" strokeWidth={2.5} dot={{ r: 3, fill: '#f59e0b' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.combo && (
                    <Line type="monotone" dataKey="combo_c" name="Combo Cong" stroke="#db2777" strokeWidth={2.5} dot={{ r: 3, fill: '#db2777' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                  {activeMachines.corbero && (
                    <Line type="monotone" dataKey="corbero_c" name="Corberó Cong" stroke="#8b5cf6" strokeWidth={2.5} dot={{ r: 3, fill: '#8b5cf6' }} activeDot={{ r: 5 }} connectNulls />
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      <AnimatePresence>
        {isAdding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden p-1 mb-4">
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase">Fecha</label>
                <input type="date" required value={formData.date} onChange={e => setFormData({...formData, date: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" disabled={!!editingId} />
              </div>
              {activeMachines.vending && (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">M. Comidas (≤ 4ºC)</label>
                  <input 
                    type="text" 
                    value={formData.vending_temp === null || formData.vending_temp === undefined ? '' : formData.vending_temp} 
                    onChange={e => {
                      const val = e.target.value.replace(',', '.');
                      if (val === '-') {
                        setFormData({...formData, vending_temp: '-'});
                      } else if (val === '' || val === '--') {
                        setFormData({...formData, vending_temp: null});
                      } else {
                        const parsed = parseFloat(val);
                        setFormData({...formData, vending_temp: isNaN(parsed) ? val : parsed});
                      }
                    }} 
                    className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.vending_temp === '-' || formData.vending_temp === null || formData.vending_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                    placeholder="APAGADO" 
                  />
                </div>
              )}
              {activeMachines.jofemar && (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">M. Jofemar (≤ 4ºC)</label>
                  <input 
                    type="text" 
                    value={formData.jofemar_temp === null || formData.jofemar_temp === undefined ? '' : formData.jofemar_temp} 
                    onChange={e => {
                      const val = e.target.value.replace(',', '.');
                      if (val === '-') {
                        setFormData({...formData, jofemar_temp: '-'});
                      } else if (val === '' || val === '--') {
                        setFormData({...formData, jofemar_temp: null});
                      } else {
                        const parsed = parseFloat(val);
                        setFormData({...formData, jofemar_temp: isNaN(parsed) ? val : parsed});
                      }
                    }} 
                    className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.jofemar_temp === '-' || formData.jofemar_temp === null || formData.jofemar_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                    placeholder="APAGADO" 
                  />
                </div>
              )}
              {activeMachines.freezer_a && (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Arcón Pequeño (A) (≤ -18ºC)</label>
                  <input 
                    type="text" 
                    value={formData.freezer_temp === null || formData.freezer_temp === undefined ? '' : formData.freezer_temp} 
                    onChange={e => {
                      const val = e.target.value.replace(',', '.');
                      if (val === '-') {
                        setFormData({...formData, freezer_temp: '-'});
                      } else if (val === '' || val === '--') {
                        setFormData({...formData, freezer_temp: null});
                      } else {
                        const parsed = parseFloat(val);
                        setFormData({...formData, freezer_temp: isNaN(parsed) ? val : parsed});
                      }
                    }} 
                    className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.freezer_temp === '-' || formData.freezer_temp === null || formData.freezer_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                    placeholder="APAGADO" 
                  />
                </div>
              )}
              {activeMachines.freezer_b && (
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Arcón Grande (B) (≤ -18ºC)</label>
                  <input 
                    type="text" 
                    value={formData.freezer_b_temp === null || formData.freezer_b_temp === undefined ? '' : formData.freezer_b_temp} 
                    onChange={e => {
                      const val = e.target.value.replace(',', '.');
                      if (val === '-') {
                        setFormData({...formData, freezer_b_temp: '-'});
                      } else if (val === '' || val === '--') {
                        setFormData({...formData, freezer_b_temp: null});
                      } else {
                        const parsed = parseFloat(val);
                        setFormData({...formData, freezer_b_temp: isNaN(parsed) ? val : parsed});
                      }
                    }} 
                    className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.freezer_b_temp === '-' || formData.freezer_b_temp === null || formData.freezer_b_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                    placeholder="APAGADO" 
                  />
                </div>
              )}
              {activeMachines.combo && (
                <>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Combo - Frigo (≤ 4ºC)</label>
                    <input 
                      type="text" 
                      value={formData.combo_frigo_temp === null || formData.combo_frigo_temp === undefined ? '' : formData.combo_frigo_temp} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '-') {
                          setFormData({...formData, combo_frigo_temp: '-'});
                        } else if (val === '' || val === '--') {
                          setFormData({...formData, combo_frigo_temp: null});
                        } else {
                          const parsed = parseFloat(val);
                          setFormData({...formData, combo_frigo_temp: isNaN(parsed) ? val : parsed});
                        }
                      }} 
                      className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.combo_frigo_temp === '-' || formData.combo_frigo_temp === null || formData.combo_frigo_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                      placeholder="APAGADO" 
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Combo - Cong. (≤ -18ºC)</label>
                    <input 
                      type="text" 
                      value={formData.combo_congelador_temp === null || formData.combo_congelador_temp === undefined ? '' : formData.combo_congelador_temp} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '-') {
                          setFormData({...formData, combo_congelador_temp: '-'});
                        } else if (val === '' || val === '--') {
                          setFormData({...formData, combo_congelador_temp: null});
                        } else {
                          const parsed = parseFloat(val);
                          setFormData({...formData, combo_congelador_temp: isNaN(parsed) ? val : parsed});
                        }
                      }} 
                      className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.combo_congelador_temp === '-' || formData.combo_congelador_temp === null || formData.combo_congelador_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                      placeholder="APAGADO" 
                    />
                  </div>
                </>
              )}
              {activeMachines.corbero && (
                <>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Corberó - Frigo (≤ 4ºC)</label>
                    <input 
                      type="text" 
                      value={formData.corbero_frigo_temp === null || formData.corbero_frigo_temp === undefined ? '' : formData.corbero_frigo_temp} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '-') {
                          setFormData({...formData, corbero_frigo_temp: '-'});
                        } else if (val === '' || val === '--') {
                          setFormData({...formData, corbero_frigo_temp: null});
                        } else {
                          const parsed = parseFloat(val);
                          setFormData({...formData, corbero_frigo_temp: isNaN(parsed) ? val : parsed});
                        }
                      }} 
                      className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.corbero_frigo_temp === '-' || formData.corbero_frigo_temp === null || formData.corbero_frigo_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                      placeholder="APAGADO" 
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-500 uppercase">Corberó - Cong. (≤ -18ºC)</label>
                    <input 
                      type="text" 
                      value={formData.corbero_congelador_temp === null || formData.corbero_congelador_temp === undefined ? '' : formData.corbero_congelador_temp} 
                      onChange={e => {
                        const val = e.target.value.replace(',', '.');
                        if (val === '-') {
                          setFormData({...formData, corbero_congelador_temp: '-'});
                        } else if (val === '' || val === '--') {
                          setFormData({...formData, corbero_congelador_temp: null});
                        } else {
                          const parsed = parseFloat(val);
                          setFormData({...formData, corbero_congelador_temp: isNaN(parsed) ? val : parsed});
                        }
                      }} 
                      className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-blue-500 transition-colors ${formData.corbero_congelador_temp === '-' || formData.corbero_congelador_temp === null || formData.corbero_congelador_temp === '' ? 'bg-red-50 border-red-200 text-red-600 font-bold placeholder:text-red-400' : 'border-slate-200 text-slate-900'}`} 
                      placeholder="APAGADO" 
                    />
                  </div>
                </>
              )}
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase">Oscilación diaria (± ºC)</label>
                <input
                  type="number"
                  min="0"
                  max="10"
                  step="0.1"
                  value={formData.oscillation === null || formData.oscillation === undefined ? '' : formData.oscillation}
                  onChange={e => {
                    const val = e.target.value;
                    setFormData({
                      ...formData,
                      oscillation: val === '' ? '' : parseFloat(val)
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500"
                  placeholder="0.5"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase">Responsable</label>
                <select value={formData.responsible} onChange={e => setFormData({...formData, responsible: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="David H.">David H.</option>
                  <option value="Lui Benitez">Lui Benitez</option>
                </select>
              </div>
              <div className="sm:col-span-2 lg:col-span-4 flex flex-col sm:flex-row justify-end gap-2 sm:gap-3 pt-2">
                {(records.length > 0 || latestManualRecord) && !editingId && (
                  <button 
                    type="button"
                    onClick={() => {
                      const lastManual = getLastManualRecord();
                      if (!lastManual) return;
                      const formOscRaw = formData.oscillation;
                      const formOsc = formOscRaw === '' || formOscRaw === null || formOscRaw === undefined
                        ? configuredOscillation
                        : Math.max(0, Number(formOscRaw));
                      setFormData({
                        ...formData,
                        vending_temp: activeMachines.vending ? getOscillatedValue(lastManual.vending_temp, formOsc, null) : null,
                        jofemar_temp: activeMachines.jofemar ? getOscillatedValue(lastManual.jofemar_temp, formOsc, null) : null,
                        freezer_temp: activeMachines.freezer_a ? getOscillatedValue(lastManual.freezer_temp, formOsc, null) : null,
                        freezer_b_temp: activeMachines.freezer_b ? getOscillatedValue(lastManual.freezer_b_temp, formOsc, null) : null,
                        combo_frigo_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_frigo_temp, formOsc, null) : null,
                        combo_congelador_temp: activeMachines.combo ? getOscillatedValue(lastManual.combo_congelador_temp, formOsc, null) : null,
                        corbero_frigo_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_frigo_temp !== undefined ? lastManual.corbero_frigo_temp : lastManual.combo_frigo_temp, formOsc, null) : null,
                        corbero_congelador_temp: activeMachines.corbero ? getOscillatedValue(lastManual.corbero_congelador_temp !== undefined ? lastManual.corbero_congelador_temp : lastManual.combo_congelador_temp, formOsc, null) : null,
                        oscillation: formOsc,
                        responsible: lastManual.responsible
                      });
                    }}
                    className="text-slate-500 hover:text-slate-700 text-xs font-semibold px-4 py-2"
                  >
                    Copiar último registro manual
                  </button>
                )}
                <button type="submit" className="bg-slate-900 text-white px-6 py-2 rounded-xl text-sm font-semibold flex items-center justify-center gap-2">
                  <CheckCircle2 className="w-4 h-4" />
                  {editingId ? 'Confirmar Actualización' : 'Confirmar y Guardar'}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[600px] sm:min-w-0">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Día</th>
                {activeMachines.vending && <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">M. Comidas</th>}
                {activeMachines.jofemar && <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">M. Jofemar</th>}
                {activeMachines.freezer_a && <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Arcón Peq.</th>}
                {activeMachines.freezer_b && <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Arcón Gde.</th>}
                {activeMachines.combo && (
                  <>
                    <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 whitespace-nowrap">Combo (Frigo)</th>
                    <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 whitespace-nowrap">Combo (Cong.)</th>
                  </>
                )}
                {activeMachines.corbero && (
                  <>
                    <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 whitespace-nowrap">Corberó (Frigo)</th>
                    <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 whitespace-nowrap">Corberó (Cong.)</th>
                  </>
                )}
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Firma</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((r, i) => (
                <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-medium text-slate-900 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span>{r.date}</span>
                      {r.is_manual ? (
                        <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-blue-50 text-blue-600">Manual</span>
                      ) : (
                        <span className="text-[9px] font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">Auto</span>
                      )}
                    </div>
                  </td>
                  {activeMachines.vending && (
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                      {(r.vending_temp === null || r.vending_temp === undefined || r.vending_temp === '-' || isNaN(Number(r.vending_temp))) ? <span className="text-red-500 font-bold uppercase text-[10px]">Apagado</span> : `${r.vending_temp} ºC`}
                    </td>
                  )}
                  {activeMachines.jofemar && (
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                      {(r.jofemar_temp === null || r.jofemar_temp === undefined || r.jofemar_temp === '-' || isNaN(Number(r.jofemar_temp))) ? <span className="text-red-500 font-bold uppercase text-[10px]">Apagado</span> : `${r.jofemar_temp} ºC`}
                    </td>
                  )}
                  {activeMachines.freezer_a && (
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                      {(r.freezer_temp === null || r.freezer_temp === undefined || r.freezer_temp === '-' || isNaN(Number(r.freezer_temp))) ? <span className="text-red-500 font-bold uppercase text-[10px]">Apagado</span> : `${r.freezer_temp} ºC`}
                    </td>
                  )}
                  {activeMachines.freezer_b && (
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                      {(r.freezer_b_temp === null || r.freezer_b_temp === undefined || r.freezer_b_temp === '-' || isNaN(Number(r.freezer_b_temp))) ? <span className="text-red-500 font-bold uppercase text-[10px]">Apagado</span> : `${r.freezer_b_temp} ºC`}
                    </td>
                  )}
                  {activeMachines.combo && (
                    <>
                      <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                        {(r.combo_frigo_temp === null || r.combo_frigo_temp === undefined || r.combo_frigo_temp === '-' || isNaN(Number(r.combo_frigo_temp))) ? <span className="text-red-500 font-bold uppercase text-[9px]">OFF</span> : `${r.combo_frigo_temp}º`}
                      </td>
                      <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                        {(r.combo_congelador_temp === null || r.combo_congelador_temp === undefined || r.combo_congelador_temp === '-' || isNaN(Number(r.combo_congelador_temp))) ? <span className="text-red-500 font-bold uppercase text-[9px]">OFF</span> : `${r.combo_congelador_temp}º`}
                      </td>
                    </>
                  )}
                  {activeMachines.corbero && (
                    <>
                      <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                        {(r.corbero_frigo_temp === null || r.corbero_frigo_temp === undefined || r.corbero_frigo_temp === '-' || isNaN(Number(r.corbero_frigo_temp))) ? <span className="text-red-500 font-bold uppercase text-[9px]">OFF</span> : `${r.corbero_frigo_temp}º`}
                      </td>
                      <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600 font-medium">
                        {(r.corbero_congelador_temp === null || r.corbero_congelador_temp === undefined || r.corbero_congelador_temp === '-' || isNaN(Number(r.corbero_congelador_temp))) ? <span className="text-red-500 font-bold uppercase text-[9px]">OFF</span> : `${r.corbero_congelador_temp}º`}
                      </td>
                    </>
                  )}
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-400 italic font-medium">{r.responsible}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                    <div className="flex items-center gap-3">
                      <button onClick={() => startEdit(r)} className="text-blue-600 hover:underline">Editar</button>
                      <button 
                        onClick={() => setConfirmDeleteId(r.id)} 
                        className="text-slate-300 hover:text-red-600 transition-colors"
                        title="Eliminar registro"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar registro?</h3>
                <p className="text-sm text-slate-500 mb-6">
                  Esta acción no se puede deshacer. Se eliminarán los datos de temperatura del día {confirmDeleteId}.
                </p>
                <div className="flex gap-3">
                  <button 
                    onClick={() => setConfirmDeleteId(null)}
                    className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors"
                  >
                    Cancelar
                  </button>
                  <button 
                    onClick={handleDelete}
                    className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors"
                  >
                    Eliminar
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <ViewFooter />
    </div>
  );
}

function CleaningView() {
  const [records, setRecords] = useState<any[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const initialForm = {
    date: format(new Date(), 'yyyy-MM-dd'),
    tasks: {} as Record<string, string>,
    responsible: 'David H.'
  };

  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('cleaning', initialForm, !!editingId);

  useEffect(() => {
    const q = query(collection(db, 'cleaning_records'), orderBy('date', 'desc'), limit(31));
    return onSnapshot(q, (snap) => {
      setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, []);

  const tasks = [
    { id: 'suelo_zona_clientes', label: 'Suelo zona clientes (D)' },
    { id: 'resto_suelos', label: 'Resto de suelos (S)' },
    { id: 'paredes_techo', label: 'Paredes y techo (A)' },
    { id: 'nevera_frigorifica', label: 'Nevera frigorífica (M)' },
    { id: 'maquinas_exterior', label: 'Máquinas exterior (D)' },
    { id: 'maquinas_interior', label: 'Máquinas interior (A)' },
    { id: 'arcon_congelador', label: 'Arcón congelador (A)' },
    { id: 'estanterias', label: 'Estanterías (S)' },
    { id: 'cubo_residuos', label: 'Cubo residuos (S)' },
    { id: 'manos', label: 'Manos (D)' },
    { id: 'utiles_limpieza', label: 'Útiles limpieza (D)' },
    { id: 'aseo', label: 'ASEO (S)' },
  ];

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await setDoc(doc(db, 'cleaning_records', formData.date), formData);
      clearDraft();
      setIsAdding(false);
      setEditingId(null);
    } catch (error) {
      console.error("Error saving cleaning record:", error);
    }
  };

  const toggleTask = (taskId: string) => {
    const newTasks = { ...formData.tasks };
    newTasks[taskId] = newTasks[taskId] === 'X' ? '' : 'X';
    setFormData({ ...formData, tasks: newTasks });
  };

  const startEdit = (record: any) => {
    setFormData(record);
    setEditingId(record.id);
    setIsAdding(true);
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'cleaning_records', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting cleaning record:", error);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase">LIMPIEZA Y DESINFECCIÓN - REGISTRO DIARIO</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Plan de Higiene - Revisión 01</p>
        </div>
        <button 
          onClick={() => {
            const responsibles = ["David H.", "Lui Benitez"];
            const randomResponsible = responsibles[Math.floor(Math.random() * responsibles.length)];
            setIsAdding(!isAdding);
            setEditingId(null);
            setFormData({ date: format(new Date(), 'yyyy-MM-dd'), tasks: {}, responsible: randomResponsible });
          }}
          className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
        >
          {isAdding ? <X className="w-4 h-4" /> : <ClipboardCheck className="w-4 h-4" />}
          {isAdding ? 'Cancelar' : 'Añadir Registro'}
        </button>
      </div>

      <AnimatePresence>
        {isAdding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden p-1 mb-4">
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4 sm:space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Fecha</label>
                  <input type="date" required value={formData.date} onChange={e => setFormData({...formData, date: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" disabled={!!editingId} />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Responsable</label>
                  <select value={formData.responsible} onChange={e => setFormData({...formData, responsible: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                    <option value="David H.">David H.</option>
                    <option value="Lui Benitez">Lui Benitez</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 sm:gap-3">
                {tasks.map(t => (
                  <button key={t.id} type="button" onClick={() => toggleTask(t.id)} className={`p-2.5 sm:p-3 rounded-xl border text-[10px] sm:text-xs font-medium transition-all text-left flex items-center justify-between ${formData.tasks[t.id] === 'X' ? 'bg-blue-600 border-blue-600 text-white' : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-blue-300'}`}>
                    {t.label} {formData.tasks[t.id] === 'X' && <CheckCircle2 className="w-3 h-3" />}
                  </button>
                ))}
              </div>
              <div className="flex justify-end">
                <button type="submit" className="w-full sm:w-auto bg-slate-900 text-white px-6 py-2 rounded-xl text-sm font-semibold">{editingId ? 'Actualizar' : 'Guardar'}</button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[800px]">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Día</th>
                {tasks.map(t => (
                  <th key={t.id} className="px-1 py-2.5 sm:py-4 border-b border-slate-200 text-center text-[8px] sm:text-[9px] leading-tight">{t.label.split('(')[0]}</th>
                ))}
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Firma</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((r, i) => (
                <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-medium text-slate-900">{r.date}</td>
                  {tasks.map(t => (
                    <td key={t.id} className="px-1 py-2.5 sm:py-4 text-[11px] text-center text-blue-600 font-bold">{r.tasks?.[t.id] || '-'}</td>
                  ))}
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-400 italic">{r.responsible}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                    <div className="flex items-center gap-3">
                      <button onClick={() => startEdit(r)} className="text-blue-600 hover:text-blue-800 font-medium">Editar</button>
                      <button onClick={() => setConfirmDeleteId(r.id)} className="text-red-500 hover:text-red-700">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar registro?</h3>
                <p className="text-sm text-slate-500 mb-6">Esta acción no se puede deshacer.</p>
                <div className="flex gap-3">
                  <button onClick={() => setConfirmDeleteId(null)} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors">Cancelar</button>
                  <button onClick={handleDelete} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors">Eliminar</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <ViewFooter />
    </div>
  );
}

function SuppliersView() {
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const initialForm = { name: '', products: '', ngrsa: '' };
  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('suppliers', initialForm, !!editingId);

  useEffect(() => {
    return onSnapshot(collection(db, 'suppliers'), (snap) => {
      setSuppliers(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      if (editingId && editingId !== formData.name) {
        await deleteDoc(doc(db, 'suppliers', editingId));
      }
      await setDoc(doc(db, 'suppliers', formData.name), formData);
      clearDraft();
      setIsAdding(false);
      setEditingId(null);
      setFormData({ name: '', products: '', ngrsa: '' });
    } catch (error) {
      console.error("Error saving supplier:", error);
    }
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'suppliers', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting supplier:", error);
    }
  };

  const startEdit = (supplier: any) => {
    setFormData(supplier);
    setEditingId(supplier.id);
    setIsAdding(true);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase tracking-tight">PLAN DE TRAZABILIDAD - LISTADO DE PROVEEDORES</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Revisión 01</p>
        </div>
        <button 
          onClick={() => {
            setIsAdding(!isAdding);
            setEditingId(null);
            setFormData({ name: '', products: '', ngrsa: '' });
          }}
          className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
        >
          {isAdding ? <X className="w-4 h-4" /> : <Truck className="w-4 h-4" />}
          {isAdding ? 'Cancelar' : 'Añadir Proveedor'}
        </button>
      </div>

      <AnimatePresence>
        {isAdding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden p-1 mb-4">
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Nombre</label>
                <input type="text" required value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Productos</label>
                <input type="text" required value={formData.products} onChange={e => setFormData({...formData, products: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">NGRSA</label>
                <input type="text" required value={formData.ngrsa} onChange={e => setFormData({...formData, ngrsa: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
              </div>
              <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-2">
                <button type="submit" className="w-full sm:w-auto bg-slate-900 text-white px-6 py-2 rounded-xl text-sm font-semibold">{editingId ? 'Actualizar' : 'Guardar'}</button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[600px] sm:min-w-0">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Proveedor</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Productos</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">NGRSA</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((s, i) => (
                <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-medium text-slate-900">{s.name}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{s.products}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{s.ngrsa}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                    <div className="flex items-center gap-3">
                      <button onClick={() => startEdit(s)} className="text-blue-600 hover:text-blue-800 font-medium">Editar</button>
                      <button onClick={() => setConfirmDeleteId(s.id)} className="text-red-500 hover:text-red-700">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar proveedor?</h3>
                <p className="text-sm text-slate-500 mb-6">
                  Esta acción no se puede deshacer. El proveedor será eliminado permanentemente.
                </p>
                <div className="flex gap-3">
                  <button 
                    onClick={() => setConfirmDeleteId(null)}
                    className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors"
                  >
                    Cancelar
                  </button>
                  <button 
                    onClick={handleDelete}
                    className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors"
                  >
                    Eliminar
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <ViewFooter />
    </div>
  );
}

function VendingView({ settings }: { settings: any }) {
  const [products, setProducts] = useState<any[]>([]);
  const [filterType, setFilterType] = useState<'all' | 'today' | '3days' | '7days' | 'expired' | 'active' | 'exhausted' | 'retired_only'>('all');
  const [sortBy, setSortBy] = useState<'entry_date' | 'expiry_date'>('entry_date');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [historyProduct, setHistoryProduct] = useState<any | null>(null);
  
  const initialForm = {
    lane: '',
    product: '',
    lot: '',
    entry_date: format(new Date(), 'yyyy-MM-dd'),
    quantity: 0,
    expiry_days: 15,
    expiry_date: format(addDays(new Date(), 15), 'yyyy-MM-dd'),
    retired_quantity: 0,
    responsible: 'David H.'
  };

  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('vending', initialForm, !!editingId);

  useEffect(() => {
    const q = query(collection(db, 'vending_products'), orderBy('entry_date', 'desc'));
    return onSnapshot(q, (snap) => {
      setProducts(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, []);

  const handleEntryDateChange = (date: string) => {
    const activeDays = parseInt(String(formData.expiry_days)) || 0;
    const newEntryDate = parseISO(date);
    const newExpiryDate = addDays(newEntryDate, activeDays);
    setFormData({
      ...formData,
      entry_date: date,
      expiry_date: format(newExpiryDate, 'yyyy-MM-dd')
    });
  };

  const handleExpiryDaysChange = (daysStr: string) => {
    const days = parseInt(daysStr) || 0;
    const entryDate = parseISO(formData.entry_date || format(new Date(), 'yyyy-MM-dd'));
    const newExpiryDate = addDays(entryDate, days);
    setFormData({
      ...formData,
      expiry_days: days,
      expiry_date: format(newExpiryDate, 'yyyy-MM-dd')
    });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const id = editingId || `${formData.entry_date}_${formData.product.replace(/\s+/g, '_')}_${formData.lot}`;
      
      let history = [];
      if (editingId) {
        const existingProduct = products.find(p => p.id === editingId);
        history = existingProduct?.history || [];
        const changes: any = {};
        if (existingProduct.quantity !== formData.quantity) changes.quantity = { from: existingProduct.quantity, to: formData.quantity };
        if (existingProduct.retired_quantity !== formData.retired_quantity) changes.retired_quantity = { from: existingProduct.retired_quantity, to: formData.retired_quantity };
        if (existingProduct.expiry_date !== formData.expiry_date) changes.expiry_date = { from: existingProduct.expiry_date, to: formData.expiry_date };
        if (existingProduct.lane !== formData.lane) changes.lane = { from: existingProduct.lane, to: formData.lane };
        
        if (Object.keys(changes).length > 0) {
          history.push({
            date: new Date().toISOString(),
            action: 'Editado',
            responsible: formData.responsible,
            changes
          });
        }
      } else {
        history.push({
          date: new Date().toISOString(),
          action: 'Creado',
          responsible: formData.responsible,
          changes: {
            quantity: formData.quantity,
            expiry_date: formData.expiry_date,
            lane: formData.lane
          }
        });
      }

      const sanitizedData = {
        ...formData,
        quantity: parseInt(String(formData.quantity)) || 0,
        retired_quantity: parseInt(String(formData.retired_quantity)) || 0,
        history
      };
      await setDoc(doc(db, 'vending_products', id), sanitizedData);
      clearDraft();
      setIsAdding(false);
      setEditingId(null);
      setFormData({
        lane: '',
        product: '',
        lot: '',
        entry_date: format(new Date(), 'yyyy-MM-dd'),
        quantity: 0,
        expiry_days: 15,
        expiry_date: format(addDays(new Date(), 15), 'yyyy-MM-dd'),
        retired_quantity: 0,
        responsible: 'David H.'
      });
    } catch (error) {
      console.error("Error saving vending product:", error);
    }
  };

  const startEdit = (product: any) => {
    setFormData(product);
    setEditingId(product.id);
    setIsAdding(true);
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'vending_products', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting vending product:", error);
    }
  };

  const updateUpdatedQuantity = async (id: string, currentData: any, newVal: string) => {
    try {
      const updatedQty = parseInt(newVal) || 0;
      const originalQty = parseInt(String(currentData.quantity)) || 0;
      const retiredQty = Math.max(0, originalQty - updatedQty);
      
      const history = currentData.history || [];
      history.push({
        date: new Date().toISOString(),
        action: 'Actualización Cantidad',
        responsible: currentData.responsible || 'David H.',
        changes: {
          quantity_actualizada: { from: originalQty - (currentData.retired_quantity || 0), to: updatedQty }
        }
      });

      await setDoc(doc(db, 'vending_products', id), {
        ...currentData,
        quantity: originalQty,
        retired_quantity: retiredQty,
        history
      });
    } catch (error) {
      console.error("Error updating quantity:", error);
    }
  };

  const updateRetired = async (id: string, currentData: any, val: string) => {
    try {
      const originalQty = parseInt(String(currentData.quantity)) || 0;
      const newRetiredQty = parseInt(val) || 0;
      
      const history = currentData.history || [];
      history.push({
        date: new Date().toISOString(),
        action: 'Actualización Retirado',
        responsible: currentData.responsible || 'David H.',
        changes: {
          retired_quantity: { from: currentData.retired_quantity || 0, to: newRetiredQty }
        }
      });

      await setDoc(doc(db, 'vending_products', id), {
        ...currentData,
        quantity: originalQty,
        retired_quantity: newRetiredQty,
        history
      });
    } catch (error) {
      console.error("Error updating retired quantity:", error);
    }
  };

  const markAsExhausted = async (id: string, currentData: any) => {
    try {
      const originalQty = parseInt(String(currentData.quantity)) || 0;
      const history = currentData.history || [];
      history.push({
        date: new Date().toISOString(),
        action: 'Marcado como Agotado',
        responsible: currentData.responsible || 'David H.',
        changes: {
          status: 'exhausted'
        }
      });

      await updateDoc(doc(db, 'vending_products', id), {
        retired_quantity: originalQty,
        removal_type: 'exhausted',
        history
      });
    } catch (error) {
      console.error("Error marking as exhausted:", error);
      alert("Error al marcar como agotado. Inténtalo de nuevo.");
    }
  };

  const markAsRetired = async (id: string, currentData: any) => {
    try {
      const originalQty = parseInt(String(currentData.quantity)) || 0;
      const history = currentData.history || [];
      history.push({
        date: new Date().toISOString(),
        action: 'Marcado como Retirado',
        responsible: currentData.responsible || 'David H.',
        changes: {
          status: 'retired'
        }
      });

      await updateDoc(doc(db, 'vending_products', id), {
        retired_quantity: originalQty,
        removal_type: 'retired',
        history
      });
    } catch (error) {
      console.error("Error marking as retired:", error);
      alert("Error al retirar producto. Inténtalo de nuevo.");
    }
  };

  const revertExhausted = async (id: string, currentData: any) => {
    try {
      const history = currentData.history || [];
      history.push({
        date: new Date().toISOString(),
        action: 'Acción Revertida',
        responsible: 'David H.',
        changes: {
          status: 'active',
          retired_quantity: 0
        }
      });
      
      await updateDoc(doc(db, 'vending_products', id), {
        retired_quantity: 0,
        removal_type: deleteField(),
        history
      });
    } catch (error) {
      console.error("Error reverting exhausted status:", error);
      alert("Error al revertir estado.");
    }
  };

  const expiringSoon = products.filter(p => {
    const expiry = parseISO(p.expiry_date);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const threeDaysFromNow = addDays(today, 3);
    return isAfter(expiry, subDays(today, 1)) && !isAfter(expiry, threeDaysFromNow);
  });

  const getProductStatus = (p: any, today: Date) => {
    const expiry = parseISO(p.expiry_date);
    const isExpired = isAfter(today, expiry);
    if (isExpired) return 'expired';

    const available = (p.quantity || 0) - (p.retired_quantity || 0);
    
    // Priority: Exhausted > Retired as per user request ("si está agotado no puede estar retirado")
    // Note: Manual "exhausted" marking or natural exhaustion (available <= 0) both count as exhausted.
    if (available <= 0 || p.removal_type === 'exhausted') {
      return 'exhausted';
    }
    
    if (p.removal_type === 'retired') return 'retired';
    
    return 'active';
  };

  const todayDate = new Date();
  todayDate.setHours(0, 0, 0, 0);

  const filteredProducts = products.filter(p => {
    const status = getProductStatus(p, todayDate);
    const expiry = parseISO(p.expiry_date);

    if (filterType === 'expired') return status === 'expired';
    if (filterType === 'exhausted') return status === 'exhausted';
    if (filterType === 'retired_only') return status === 'retired';
    if (filterType === 'active') return status === 'active';
    
    // Date-based filters still work on top of the base list
    if (filterType === 'today') return format(expiry, 'yyyy-MM-dd') === format(todayDate, 'yyyy-MM-dd');
    if (filterType === '3days') {
      const threeDaysFromNow = addDays(todayDate, 3);
      return isAfter(expiry, subDays(todayDate, 1)) && !isAfter(expiry, threeDaysFromNow);
    }
    if (filterType === '7days') {
      const weekFromNow = addDays(todayDate, 7);
      return isAfter(expiry, subDays(todayDate, 1)) && !isAfter(expiry, weekFromNow);
    }
    return true; // 'all'
  }).sort((a, b) => {
    const valA = new Date(a[sortBy]).getTime();
    const valB = new Date(b[sortBy]).getTime();
    return sortOrder === 'asc' ? valA - valB : valB - valA;
  });

  const counts = {
    all: products.length,
    active: products.filter(p => getProductStatus(p, todayDate) === 'active').length,
    exhausted: products.filter(p => getProductStatus(p, todayDate) === 'exhausted').length,
    retired: products.filter(p => getProductStatus(p, todayDate) === 'retired').length,
    expired: products.filter(p => getProductStatus(p, todayDate) === 'expired').length,
    today: products.filter(p => format(parseISO(p.expiry_date), 'yyyy-MM-dd') === format(todayDate, 'yyyy-MM-dd')).length
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase">MÁQUINA EXPENDEDORA DE COMIDAS</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Plan de Trazabilidad - Revisión 01</p>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={async () => {
              const btn = document.activeElement as HTMLButtonElement;
              btn.disabled = true;
              try {
                const res = await fetch('/api/check-food-alerts', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ adminEmail: 'davidhinojo@gmail.com' })
                });
                const data = await res.json();
                if (data.status === "Food alerts sent") alert(`Alerta enviada: ${data.count} productos caducan hoy.`);
                else if (data.status === "Food alerts disabled in settings") alert("Las alertas por email están desactivadas en Ajustes.");
                else alert("No hay productos que caduquen hoy.");
              } catch (err) {
                alert("Error al comprobar alertas de caducidad.");
              } finally {
                btn.disabled = false;
              }
            }}
            className="p-2 text-slate-400 hover:text-blue-600 transition-colors"
            title="Comprobar alertas de caducidad"
          >
            <Bell className="w-5 h-5" />
          </button>
          <button 
            onClick={() => {
              setIsAdding(!isAdding);
              setEditingId(null);
              setFormData({
                lane: '',
                product: '',
                lot: '',
                entry_date: format(new Date(), 'yyyy-MM-dd'),
                quantity: 0,
                expiry_date: format(addDays(new Date(), 15), 'yyyy-MM-dd'),
                retired_quantity: 0,
                responsible: 'David H.'
              });
            }}
            className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
          >
            {isAdding ? <X className="w-4 h-4" /> : <Package className="w-4 h-4" />}
            {isAdding ? 'Cancelar' : 'Añadir Producto'}
          </button>
        </div>
      </div>

      {/* Expiry Filters */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-2 rounded-xl border border-slate-200 shadow-sm transition-all overflow-x-auto pb-3 sm:pb-2">
        <div className="flex items-center gap-2 min-w-max">
          <span className="text-[10px] font-bold text-slate-400 uppercase px-2 tracking-widest flex items-center gap-1.5 border-r border-slate-100 mr-1">
            Filtros
          </span>
          <button 
            onClick={() => setFilterType('all')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all uppercase tracking-tight flex items-center gap-2 ${filterType === 'all' ? 'bg-slate-900 text-white shadow-md' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            Todos
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'all' ? 'bg-slate-700 text-slate-300' : 'bg-slate-100 text-slate-400'}`}>{counts.all}</span>
          </button>
          
          <div className="h-4 w-[1px] bg-slate-200 mx-1" />
          
          <button 
            onClick={() => setFilterType('active')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === 'active' ? 'bg-emerald-600 text-white shadow-md' : 'text-emerald-600 hover:bg-emerald-50'}`}
          >
            Disponibles
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'active' ? 'bg-emerald-700 text-emerald-100' : 'bg-emerald-50 text-emerald-600'}`}>{counts.active}</span>
          </button>
          <button 
            onClick={() => setFilterType('exhausted')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === 'exhausted' ? 'bg-slate-500 text-white shadow-md' : 'text-slate-500 hover:bg-slate-100'}`}
          >
            Agotados
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'exhausted' ? 'bg-slate-600 text-slate-200' : 'bg-slate-100 text-slate-500'}`}>{counts.exhausted}</span>
          </button>
          <button 
            onClick={() => setFilterType('retired_only')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === 'retired_only' ? 'bg-rose-500 text-white shadow-md' : 'text-rose-500 hover:bg-rose-50'}`}
          >
            Retirados
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'retired_only' ? 'bg-rose-600 text-rose-100' : 'bg-rose-50 text-rose-500'}`}>{counts.retired}</span>
          </button>

          <div className="h-4 w-[1px] bg-slate-200 mx-1" />

          <button 
            onClick={() => setFilterType('expired')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === 'expired' ? 'bg-rose-900 text-white shadow-md' : 'text-rose-900 hover:bg-rose-50'}`}
          >
            Caducados
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'expired' ? 'bg-rose-800 text-rose-200' : 'bg-rose-100 text-rose-900'}`}>{counts.expired}</span>
          </button>
          <button 
            onClick={() => setFilterType('today')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === 'today' ? 'bg-rose-600 text-white shadow-md' : 'text-rose-600 hover:bg-rose-50'}`}
          >
            <div className={`w-1.5 h-1.5 rounded-full ${filterType === 'today' ? 'bg-white animate-pulse' : 'bg-red-500'}`} />
            Hoy
            <span className={`px-1.5 py-0.5 rounded-md text-[9px] ${filterType === 'today' ? 'bg-rose-700 text-rose-100' : 'bg-rose-50 text-rose-600'}`}>{counts.today}</span>
          </button>
          <button 
            onClick={() => setFilterType('3days')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === '3days' ? 'bg-amber-500 text-white shadow-md' : 'text-amber-600 hover:bg-amber-50'}`}
          >
            Prox. 3 Días
          </button>
          <button 
            onClick={() => setFilterType('7days')}
            className={`px-3 py-1.5 rounded-lg text-[10px] sm:text-xs font-bold transition-all flex items-center gap-2 uppercase tracking-tight ${filterType === '7days' ? 'bg-blue-500 text-white shadow-md' : 'text-blue-600 hover:bg-blue-50'}`}
          >
            Esta Semana
          </button>
        </div>
      </div>

      <AnimatePresence>
        {settings.show_ui_alerts && expiringSoon.length > 0 && (
          <motion.div 
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-amber-50 border border-amber-200 rounded-2xl p-3 sm:p-4 flex items-start gap-3 sm:gap-4"
          >
            <div className="bg-amber-100 p-1.5 sm:p-2 rounded-xl shrink-0">
              <AlertTriangle className="w-4 h-4 sm:w-5 sm:h-5 text-amber-600" />
            </div>
            <div className="min-w-0">
              <h4 className="text-xs sm:text-sm font-bold text-amber-900 uppercase tracking-tight">Productos próximos a caducar</h4>
              <p className="text-[10px] sm:text-xs text-amber-700 mt-0.5">
                Hay {expiringSoon.length} {expiringSoon.length === 1 ? 'producto' : 'productos'} que caducan pronto.
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {expiringSoon.map((p, idx) => (
                  <span key={idx} className="bg-white/60 border border-amber-200 px-2 py-0.5 rounded-lg text-[9px] font-bold text-amber-800 uppercase">
                    {p.product} ({format(parseISO(p.expiry_date), 'dd/MM')})
                  </span>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {isAdding && (
          <motion.div 
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden p-1 mb-4"
          >
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Carril</label>
                <input 
                  type="text" 
                  required
                  placeholder="Ej: 1 o A1"
                  value={formData.lane}
                  onChange={e => setFormData({...formData, lane: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Producto</label>
                <input 
                  type="text" 
                  required
                  placeholder="Nombre del producto"
                  value={formData.product}
                  onChange={e => setFormData({...formData, product: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Lote</label>
                <input 
                  type="text" 
                  required
                  placeholder="Número de lote"
                  value={formData.lot}
                  onChange={e => setFormData({...formData, lot: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha Entrada</label>
                <input 
                  type="date" 
                  required
                  value={formData.entry_date}
                  onChange={e => handleEntryDateChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Cantidad</label>
                <input 
                  type="number" 
                  required
                  value={formData.quantity === undefined || formData.quantity === null || isNaN(formData.quantity) ? '' : formData.quantity}
                  onChange={e => setFormData({...formData, quantity: e.target.value === '' ? NaN : parseInt(e.target.value)})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Días para Caducidad (desde entrada)</label>
                <input 
                  type="number" 
                  required
                  min="0"
                  value={formData.expiry_days === undefined || formData.expiry_days === null ? '' : formData.expiry_days}
                  onChange={e => handleExpiryDaysChange(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                  placeholder="Ej. 15"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha Caducidad</label>
                <input 
                  type="date" 
                  required
                  value={formData.expiry_date}
                  onChange={e => setFormData({...formData, expiry_date: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Cant. Prod. Retirado</label>
                <input 
                  type="number" 
                  value={formData.retired_quantity === undefined || formData.retired_quantity === null || isNaN(formData.retired_quantity) ? '' : formData.retired_quantity}
                  onChange={e => setFormData({...formData, retired_quantity: e.target.value === '' ? NaN : parseInt(e.target.value)})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Responsable</label>
                <select value={formData.responsible} onChange={e => setFormData({...formData, responsible: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="David H.">David H.</option>
                  <option value="Lui Benitez">Lui Benitez</option>
                </select>
              </div>
              <div className="sm:col-span-2 lg:col-span-3 flex flex-col sm:flex-row justify-end items-center gap-3 pt-2">
                {editingId && (
                  <button 
                    type="button"
                    onClick={() => {
                      if (confirm('¿Marcar este producto como AGOTADO?')) {
                        const originalProduct = products.find(p => p.id === editingId);
                        if (originalProduct) {
                          markAsExhausted(editingId, originalProduct);
                          setIsAdding(false);
                          setEditingId(null);
                        }
                      }
                    }}
                    className="w-full sm:w-auto bg-slate-100 hover:bg-slate-200 text-slate-700 px-6 py-2 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors border border-slate-200"
                  >
                    <PackageCheck className="w-4 h-4 text-slate-500" /> Marcar como AGOTADO
                  </button>
                )}
                <button 
                  type="submit"
                  className="w-full sm:w-auto bg-slate-900 hover:bg-slate-800 text-white px-6 py-2 rounded-xl text-sm font-semibold transition-colors shadow-sm"
                >
                  {editingId ? 'Actualizar Producto' : 'Guardar en Máquina'}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-auto scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent">
          <table className="w-full text-left border-collapse min-w-[800px]">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Carril</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Producto</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Lote</th>
                <th 
                  className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors group"
                  onClick={() => {
                    if (sortBy === 'entry_date') {
                      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
                    } else {
                      setSortBy('entry_date');
                      setSortOrder('desc');
                    }
                  }}
                >
                  <div className="flex items-center gap-2">
                    Entrada
                    <div className="flex flex-col opacity-40 group-hover:opacity-100">
                      <ChevronUp className={`w-2 h-2 ${sortBy === 'entry_date' && sortOrder === 'asc' ? 'text-blue-600 opacity-100' : ''}`} />
                      <ChevronDown className={`w-2 h-2 ${sortBy === 'entry_date' && sortOrder === 'desc' ? 'text-blue-600 opacity-100' : ''}`} />
                    </div>
                  </div>
                </th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Cantidad</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Cant. Actualizada</th>
                <th 
                  className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors group"
                  onClick={() => {
                    if (sortBy === 'expiry_date') {
                      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
                    } else {
                      setSortBy('expiry_date');
                      setSortOrder('asc');
                    }
                  }}
                >
                  <div className="flex items-center gap-2">
                    Caducidad
                    <div className="flex flex-col opacity-40 group-hover:opacity-100">
                      <ChevronUp className={`w-2 h-2 ${sortBy === 'expiry_date' && sortOrder === 'asc' ? 'text-blue-600 opacity-100' : ''}`} />
                      <ChevronDown className={`w-2 h-2 ${sortBy === 'expiry_date' && sortOrder === 'desc' ? 'text-blue-600 opacity-100' : ''}`} />
                    </div>
                  </div>
                </th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Retirado</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Firma</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200 bg-slate-50">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-slate-400 italic text-sm">
                    {filterType === 'all' ? 'No hay productos registrados en la máquina.' : 'No hay productos que coincidan con el filtro seleccionado.'}
                  </td>
                </tr>
              ) : (
                filteredProducts.map((p, i) => {
                    const status = getProductStatus(p, todayDate);
                    const expiry = parseISO(p.expiry_date);
                    const hasExpired = isAfter(todayDate, expiry);
                    const hasExhausted = (p.quantity || 0) - (p.retired_quantity || 0) <= 0 || p.removal_type === 'exhausted';
                    const hasRetired = p.removal_type === 'retired';
                    
                    const isExpired = status === 'expired';
                    const isExhausted = status === 'exhausted';
                    const isRetired = status === 'retired';
                    const isExpiringSoon = status === 'active' && !isAfter(expiry, addDays(todayDate, 3));
                    const isInactive = isExpired || isExhausted || isRetired;

                    return (
                      <tr 
                        key={i} 
                        className={`hover:bg-slate-50 transition-colors relative border-l-4 ${
                          hasExpired ? 'bg-red-50 border-l-red-500 text-red-900' : 
                          hasExhausted ? 'bg-slate-100 border-l-slate-400 grayscale-[0.2]' : 
                          hasRetired ? 'bg-rose-50/30 border-l-rose-300' :
                          isExpiringSoon ? 'bg-amber-50 border-l-amber-400' : 
                          'border-l-transparent'
                        } ${isInactive ? (hasExpired ? 'opacity-100' : 'opacity-70') : ''} ${hasExpired ? 'font-bold outline outline-1 outline-red-100 -outline-offset-1' : ''}`}
                      >
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-bold ${hasExpired ? 'text-red-700' : isInactive ? 'text-slate-400' : isExpiringSoon ? 'text-amber-700' : 'text-blue-600'}`}>{p.lane || '-'}</td>
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm ${hasExpired ? 'font-bold text-red-900 underline decoration-red-200' : 'font-medium'} ${isInactive && !hasExpired ? 'text-slate-400' : isExpiringSoon ? 'text-amber-900' : 'text-slate-900'}`}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={isInactive && !hasExpired ? 'line-through decoration-slate-300' : ''}>{p.product}</span>
                            {hasExpired && (
                              <span className="flex items-center gap-1 text-[8px] bg-red-600 text-white px-2 py-0.5 rounded-md font-black uppercase tracking-wider shadow-lg animate-bounce ring-2 ring-red-300">
                                <AlertTriangle className="w-2.5 h-2.5" /> Caducado
                              </span>
                            )}
                            {hasExhausted && (
                              <span className={`text-[8px] px-1.5 py-0.5 rounded-md font-black uppercase tracking-wider shadow-sm ${hasExpired ? 'bg-slate-300 text-slate-600 opacity-60' : 'bg-slate-600 text-white'}`}>
                                Agotado
                              </span>
                            )}
                            {hasRetired && !hasExhausted && (
                              <span className="text-[8px] px-1.5 py-0.5 rounded-md font-black uppercase tracking-wider bg-rose-500 text-white shadow-sm">
                                Retirado
                              </span>
                            )}
                            {isExpiringSoon && (
                              <span className="flex items-center gap-1 text-[8px] bg-amber-500 text-white px-1.5 py-0.5 rounded-md font-black uppercase tracking-wider shadow-sm">
                                <Clock className="w-2.5 h-2.5" /> Próx. Caducidad
                              </span>
                            )}
                          </div>
                        </td>
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm ${hasExpired ? 'font-bold text-red-800' : isInactive ? 'text-slate-400' : isExpiringSoon ? 'text-amber-800' : 'text-slate-600'}`}>{p.lot}</td>
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm ${hasExpired ? 'font-bold text-red-800' : isInactive ? 'text-slate-400' : isExpiringSoon ? 'text-amber-800' : 'text-slate-600'}`}>{format(parseISO(p.entry_date), 'dd/MM/yyyy')}</td>
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm ${hasExpired ? 'font-bold text-red-800' : isInactive ? 'text-slate-400' : isExpiringSoon ? 'text-amber-800' : 'text-slate-600'}`}>{p.quantity}</td>
                        <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                          <input 
                            key={`qty_${p.id}_${p.retired_quantity}`}
                            type="number"
                            disabled={isInactive}
                            defaultValue={p.quantity - (isNaN(p.retired_quantity) ? 0 : p.retired_quantity)}
                            onBlur={(e) => updateUpdatedQuantity(p.id, p, e.target.value)}
                            className={`w-14 sm:w-20 px-2 py-1 rounded border border-slate-200 text-center focus:ring-1 focus:ring-blue-500 outline-none text-[11px] sm:text-sm font-bold ${isInactive ? 'text-slate-400 bg-slate-50 cursor-not-allowed' : isExpiringSoon ? 'bg-amber-50/50 border-amber-200 text-amber-900' : 'text-slate-900'}`}
                          />
                        </td>
                        <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-center">
                          <span className={`px-2 py-1 rounded-lg text-[10px] sm:text-xs font-black shadow-sm border ${
                            hasExpired ? 'bg-rose-600 text-white border-rose-700 animate-pulse ring-2 ring-rose-300' : 
                            hasExhausted ? 'bg-slate-100 text-slate-400 border-slate-200' :
                            hasRetired ? 'bg-rose-50 text-rose-400 border-rose-100' :
                            isExpiringSoon ? 'bg-amber-100 text-amber-700 border-amber-200' : 
                            'bg-slate-50 text-slate-700 border-slate-100'
                          }`}>
                            {format(parseISO(p.expiry_date), 'dd/MM/yyyy')}
                          </span>
                        </td>
                        <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                          <input 
                            key={`ret_${p.id}_${p.retired_quantity}`}
                            type="number"
                            disabled={isInactive}
                            defaultValue={isNaN(p.retired_quantity) ? 0 : p.retired_quantity}
                            onBlur={(e) => updateRetired(p.id, p, e.target.value)}
                            className={`w-14 sm:w-20 px-2 py-1 rounded border border-slate-200 text-center focus:ring-1 focus:ring-blue-500 outline-none text-[11px] sm:text-sm ${isInactive ? 'text-slate-400 bg-slate-50 cursor-not-allowed' : isExpiringSoon ? 'bg-amber-50/50 border-amber-200 text-amber-900' : ''}`}
                          />
                        </td>
                        <td className={`px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-400 italic ${isInactive ? 'opacity-50' : isExpiringSoon ? 'text-amber-600/70' : ''}`}>{p.responsible}</td>
                        <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-3">
                              <button onClick={() => startEdit(p)} className="text-blue-600 hover:text-blue-800 font-medium">Editar</button>
                              <button 
                                onClick={() => setHistoryProduct(p)} 
                                className="text-slate-400 hover:text-slate-600 transition-colors"
                                title="Ver historial"
                              >
                                <History className="w-4 h-4" />
                              </button>
                              <button onClick={() => setConfirmDeleteId(p.id)} className="text-red-500 hover:text-red-700">
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                            {!isInactive ? (
                              <div className="flex flex-wrap gap-2 mt-1">
                                <button 
                                  onClick={() => markAsExhausted(p.id, p)} 
                                  className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 text-slate-700 px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider transition-colors shadow-sm"
                                  title="Marcar como agotado"
                                >
                                  <PackageCheck className="w-2.5 h-2.5 text-slate-500" /> Agotado
                                </button>
                                <button 
                                  onClick={() => markAsRetired(p.id, p)} 
                                  className="flex items-center gap-1 bg-rose-50 hover:bg-rose-100 text-rose-700 px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider transition-colors shadow-sm"
                                  title="Retirar producto"
                                >
                                  <LogOut className="w-2.5 h-2.5 text-rose-500" /> Retirado
                                </button>
                              </div>
                            ) : (
                              <button 
                                onClick={() => revertExhausted(p.id, p)} 
                                className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 text-slate-600 px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider transition-colors"
                              >
                                <RefreshCw className="w-2.5 h-2.5" /> Revertir
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar producto?</h3>
                <p className="text-sm text-slate-500 mb-6">Esta acción no se puede deshacer.</p>
                <div className="flex gap-3">
                  <button onClick={() => setConfirmDeleteId(null)} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors">Cancelar</button>
                  <button onClick={handleDelete} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors">Eliminar</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {historyProduct && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden max-h-[80vh] flex flex-col"
            >
              <div className="p-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-tight flex items-center gap-2">
                    <History className="w-4 h-4 text-blue-600" />
                    Historial de Producto
                  </h3>
                  <p className="text-[10px] text-slate-500 font-medium uppercase mt-0.5">{historyProduct.product} - Lote: {historyProduct.lot}</p>
                </div>
                <button onClick={() => setHistoryProduct(null)} className="p-1 hover:bg-slate-200 rounded-lg transition-colors">
                  <X className="w-5 h-5 text-slate-400" />
                </button>
              </div>
              
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 scrollbar-thin scrollbar-thumb-slate-200">
                {(!historyProduct.history || historyProduct.history.length === 0) ? (
                  <div className="text-center py-12 text-slate-400 italic text-sm">
                    No hay registros de cambios para este producto.
                  </div>
                ) : (
                  <div className="space-y-6 relative before:absolute before:left-[11px] before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-100">
                    {[...historyProduct.history].reverse().map((entry: any, idx: number) => (
                      <div key={idx} className="relative pl-8">
                        <div className="absolute left-0 top-1.5 w-6 h-6 rounded-full bg-white border-2 border-slate-200 flex items-center justify-center z-10">
                          <div className="w-2 h-2 rounded-full bg-blue-500" />
                        </div>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-2">
                          <span className="text-[10px] font-bold text-blue-600 uppercase tracking-wider">{entry.action}</span>
                          <span className="text-[10px] text-slate-400 font-medium">{format(new Date(entry.date), 'dd/MM/yyyy HH:mm')}</span>
                        </div>
                        <div className="bg-slate-50 rounded-xl p-3 border border-slate-100">
                          <div className="text-[11px] font-bold text-slate-700 mb-2 flex items-center gap-1.5">
                             Responsable: <span className="text-slate-900 px-1.5 py-0.5 bg-white border border-slate-200 rounded-md">{entry.responsible}</span>
                          </div>
                          
                          <div className="space-y-1.5">
                            {Object.entries(entry.changes).map(([key, value]: [string, any], cIdx) => (
                              <div key={cIdx} className="text-[10px] flex flex-wrap items-center gap-1.5">
                                <span className="text-slate-500 font-medium capitalize">{key.replace(/_/g, ' ')}:</span>
                                {typeof value === 'object' && value !== null && 'from' in value ? (
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-slate-400 line-through bg-slate-100 px-1 rounded">{String(value.from)}</span>
                                    <ChevronRight className="w-3 h-3 text-slate-300" />
                                    <span className="text-slate-900 font-bold bg-white px-1.5 py-0.5 rounded border border-slate-200">{String(value.to)}</span>
                                  </div>
                                ) : (
                                  <span className="text-slate-900 font-bold bg-white px-1.5 py-0.5 rounded border border-slate-200">{String(value)}</span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              
              <div className="p-4 border-t border-slate-100 bg-slate-50 flex justify-end">
                <button 
                  onClick={() => setHistoryProduct(null)}
                  className="px-6 py-2 bg-slate-900 text-white rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-slate-800 transition-colors shadow-sm"
                >
                  Cerrar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <ViewFooter />
    </div>
  );
}

function IncidentsView() {
  const [records, setRecords] = useState<any[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const initialForm = {
    date: format(new Date(), 'yyyy-MM-dd'),
    description: '',
    corrective_action: '',
    responsible: 'David H.'
  };

  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('incidents', initialForm, !!editingId);

  useEffect(() => {
    const q = query(collection(db, 'incidents'), orderBy('date', 'desc'));
    return onSnapshot(q, (snap) => {
      setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const id = editingId || `${formData.date}_${Date.now()}`;
      await setDoc(doc(db, 'incidents', id), formData);
      clearDraft();
      setIsAdding(false);
      setEditingId(null);
      setFormData({ date: format(new Date(), 'yyyy-MM-dd'), description: '', corrective_action: '', responsible: 'David H.' });
    } catch (error) {
      console.error("Error saving incident:", error);
    }
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'incidents', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting incident:", error);
    }
  };

  const startEdit = (record: any) => {
    setFormData(record);
    setEditingId(record.id);
    setIsAdding(true);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase tracking-tight">REGISTRO DE INCIDENCIAS Y ACCIONES CORRECTORAS</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Gestión de Incidencias - Revisión 01</p>
        </div>
        <button 
          onClick={() => {
            setIsAdding(!isAdding);
            setEditingId(null);
            setFormData({ date: format(new Date(), 'yyyy-MM-dd'), description: '', corrective_action: '', responsible: 'David H.' });
          }}
          className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
        >
          {isAdding ? <X className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          {isAdding ? 'Cancelar' : 'Añadir Incidencia'}
        </button>
      </div>

      <AnimatePresence>
        {isAdding && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden p-1 mb-4">
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm space-y-3 sm:space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha</label>
                  <input type="date" required value={formData.date} onChange={e => setFormData({...formData, date: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Responsable</label>
                  <select value={formData.responsible} onChange={e => setFormData({...formData, responsible: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                    <option value="David H.">David H.</option>
                    <option value="Lui Benitez">Lui Benitez</option>
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Incidencia Detectada</label>
                <textarea required value={formData.description} onChange={e => setFormData({...formData, description: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500 h-20 sm:h-24" />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Medidas Correctoras Aplicadas</label>
                <textarea required value={formData.corrective_action} onChange={e => setFormData({...formData, corrective_action: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500 h-20 sm:h-24" />
              </div>
              <div className="flex justify-end pt-2">
                <button type="submit" className="w-full sm:w-auto bg-slate-900 text-white px-6 py-2 rounded-xl text-sm font-semibold">{editingId ? 'Actualizar' : 'Guardar'}</button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[700px]">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Fecha</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Incidencia Detectada</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Medidas Correctoras Aplicadas</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Firma</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.map((r, i) => (
                <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-medium text-slate-900">{r.date}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.description}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.corrective_action}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-400 italic">{r.responsible}</td>
                  <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                    <div className="flex items-center gap-3">
                      <button onClick={() => startEdit(r)} className="text-blue-600 hover:text-blue-800 font-medium">Editar</button>
                      <button onClick={() => setConfirmDeleteId(r.id)} className="text-red-500 hover:text-red-700">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-sm:w-[90vw] overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar incidencia?</h3>
                <p className="text-sm text-slate-500 mb-6">Esta acción no se puede deshacer.</p>
                <div className="flex gap-3">
                  <button onClick={() => setConfirmDeleteId(null)} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors">Cancelar</button>
                  <button onClick={handleDelete} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors">Eliminar</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <ViewFooter />
    </div>
  );
}

function TrainingView() {
  const [records, setRecords] = useState<any[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  
  const initialForm = {
    date: format(new Date(), 'yyyy-MM-dd'),
    employee_name: '',
    position: '',
    training_type: '',
    company: '',
    responsible: 'David H.'
  };

  const { formData, setFormData, hasDraft, restoreDraft, clearDraft } = useAutoSave('training', initialForm, !!editingId);

  useEffect(() => {
    const q = query(collection(db, 'training_records'), orderBy('date', 'desc'));
    return onSnapshot(q, (snap) => {
      setRecords(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const id = editingId || `${formData.date}_${formData.employee_name.replace(/\s+/g, '_')}`;
      await setDoc(doc(db, 'training_records', id), formData);
      clearDraft();
      setIsAdding(false);
      setEditingId(null);
      setFormData({
        date: format(new Date(), 'yyyy-MM-dd'),
        employee_name: '',
        position: '',
        training_type: '',
        company: '',
        responsible: 'David H.'
      });
    } catch (error) {
      console.error("Error saving training record:", error);
    }
  };

  const handleDelete = async () => {
    if (!confirmDeleteId) return;
    try {
      await deleteDoc(doc(db, 'training_records', confirmDeleteId));
      setConfirmDeleteId(null);
    } catch (error) {
      console.error("Error deleting training record:", error);
    }
  };

  const startEdit = (record: any) => {
    setFormData(record);
    setEditingId(record.id);
    setIsAdding(true);
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm sm:text-lg font-bold text-slate-900 uppercase tracking-tight">PLAN DE FORMACIÓN DE MANIPULADORES</h3>
          <p className="text-[10px] sm:text-xs text-slate-500">Registro de Empleados y Actividades Formativas - Revisión 01</p>
        </div>
        <button 
          onClick={() => {
            setIsAdding(!isAdding);
            setEditingId(null);
            setFormData({
              date: format(new Date(), 'yyyy-MM-dd'),
              employee_name: '',
              position: '',
              training_type: '',
              company: '',
              responsible: 'David H.'
            });
          }}
          className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors flex items-center justify-center gap-2"
        >
          {isAdding ? <X className="w-4 h-4" /> : <RefreshCw className="w-4 h-4" />}
          {isAdding ? 'Cancelar' : 'Añadir Registro'}
        </button>
      </div>

      <AnimatePresence>
        {isAdding && (
          <motion.div 
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden p-1 mb-4"
          >
            {hasDraft && <DraftAlert onRestore={restoreDraft} onClear={clearDraft} />}
            <form onSubmit={handleSubmit} className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Fecha de la Formación</label>
                <input 
                  type="date" 
                  required
                  value={formData.date}
                  onChange={e => setFormData({...formData, date: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Nombre Empleado</label>
                <input 
                  type="text" 
                  required
                  placeholder="Ej: Juan Pérez"
                  value={formData.employee_name}
                  onChange={e => setFormData({...formData, employee_name: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Puesto de Trabajo</label>
                <input 
                  type="text" 
                  required
                  placeholder="Ej: Reponedor"
                  value={formData.position}
                  onChange={e => setFormData({...formData, position: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Tipo de Act. Formativa</label>
                <input 
                  type="text" 
                  required
                  placeholder="Ej: Curso Manipulador"
                  value={formData.training_type}
                  onChange={e => setFormData({...formData, training_type: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Empresa de Formación</label>
                <input 
                  type="text" 
                  required
                  placeholder="Ej: CLYSA"
                  value={formData.company}
                  onChange={e => setFormData({...formData, company: e.target.value})}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">Responsable</label>
                <select value={formData.responsible} onChange={e => setFormData({...formData, responsible: e.target.value})} className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm outline-none focus:ring-2 focus:ring-blue-500">
                  <option value="David H.">David H.</option>
                  <option value="Lui Benitez">Lui Benitez</option>
                </select>
              </div>
              <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-2">
                <button 
                  type="submit"
                  className="w-full sm:w-auto bg-slate-900 hover:bg-slate-800 text-white px-6 py-2 rounded-xl text-sm font-semibold transition-colors"
                >
                  {editingId ? 'Actualizar Registro' : 'Guardar Registro'}
                </button>
              </div>
            </form>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[800px]">
            <thead>
              <tr className="bg-slate-50 text-slate-500 text-[9px] sm:text-[10px] font-semibold uppercase tracking-wider">
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Fecha</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Empleado</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Puesto</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Tipo Actividad</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Empresa Formadora</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Firma</th>
                <th className="px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-200">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-12 text-center text-slate-400 italic text-sm">
                    No hay registros de formación todavía.
                  </td>
                </tr>
              ) : (
                records.map((r, i) => (
                  <tr key={i} className="hover:bg-slate-50/50 transition-colors">
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm font-medium text-slate-900">{format(parseISO(r.date), 'dd/MM/yyyy')}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.employee_name}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.position}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.training_type}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-600">{r.company}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm text-slate-400 italic">{r.responsible}</td>
                    <td className="px-3 sm:px-6 py-2.5 sm:py-4 text-[11px] sm:text-sm">
                      <div className="flex items-center gap-3">
                        <button onClick={() => startEdit(r)} className="text-blue-600 hover:text-blue-800 font-medium">Editar</button>
                        <button onClick={() => setConfirmDeleteId(r.id)} className="text-red-500 hover:text-red-700">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <AnimatePresence>
        {confirmDeleteId && (
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-2xl shadow-xl w-full max-w-sm overflow-hidden"
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
                  <AlertTriangle className="w-6 h-6 text-red-600" />
                </div>
                <h3 className="text-lg font-bold text-slate-900 mb-2">¿Eliminar registro?</h3>
                <p className="text-sm text-slate-500 mb-6">Esta acción no se puede deshacer.</p>
                <div className="flex gap-3">
                  <button onClick={() => setConfirmDeleteId(null)} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-slate-600 hover:bg-slate-100 transition-colors">Cancelar</button>
                  <button onClick={handleDelete} className="flex-1 px-4 py-2 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 transition-colors">Eliminar</button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <ViewFooter />
    </div>
  );
}

function SettingsView({ settings, onUpdate }: { settings: any, onUpdate: (s: any) => void }) {
  const [saving, setSaving] = useState(false);

  const toggleSetting = async (key: string, subkey?: string) => {
    let newSettings = { ...settings };
    if (subkey) {
      newSettings.active_machines = {
        ...newSettings.active_machines,
        [subkey]: !newSettings.active_machines[subkey]
      };
    } else {
      newSettings[key] = !newSettings[key];
    }
    
    onUpdate(newSettings);
    setSaving(true);
    try {
      await setDoc(doc(db, 'settings', 'global'), newSettings, { merge: true });
    } catch (error) {
      console.error("Error saving settings:", error);
    } finally {
      setSaving(false);
    }
  };

  const setAllMachines = async (active: boolean) => {
    let newSettings = { ...settings };
    const allActive = {};
    machines.forEach(m => {
      allActive[m.id] = active;
    });
    newSettings.active_machines = allActive;
    
    onUpdate(newSettings);
    setSaving(true);
    try {
      await setDoc(doc(db, 'settings', 'global'), newSettings, { merge: true });
    } catch (error) {
      console.error("Error saving settings:", error);
    } finally {
      setSaving(false);
    }
  };

  const machines = [
    { id: 'vending', label: 'Máquina Comidas', description: 'Registro diario de temperatura para M. Comidas' },
    { id: 'jofemar', label: 'Máquina Jofemar', description: 'Registro diario de temperatura para M. Jofemar' },
    { id: 'freezer_a', label: 'Arcón Pequeño (A)', description: 'Registro diario de temperatura para Arcón Pequeño' },
    { id: 'freezer_b', label: 'Arcón Grande (B)', description: 'Registro diario de temperatura para Arcón Grande' },
    { id: 'combo', label: 'Frigorífico Combo', description: 'Registro de temperatura para Frigorífico y Congelador Combo' },
    { id: 'corbero', label: 'Combo Corberó', description: 'Registro de temperatura para Frigorífico y Congelador Corberó' },
  ];

  const activeMachines = {
    vending: true,
    jofemar: true,
    freezer_a: true,
    freezer_b: false,
    combo: true,
    corbero: true,
    ...(settings.active_machines || {})
  };

  const configuredOscillation =
    settings.temp_oscillation !== undefined &&
    settings.temp_oscillation !== null &&
    !isNaN(Number(settings.temp_oscillation))
      ? Math.max(0, Number(settings.temp_oscillation))
      : 0.5;
  const [oscInput, setOscInput] = useState(String(configuredOscillation));

  useEffect(() => {
    setOscInput(String(configuredOscillation));
  }, [configuredOscillation]);

  const saveOscillation = async (val: string) => {
    const parsed = parseFloat(val.replace(',', '.'));
    const nextOsc = isNaN(parsed) ? configuredOscillation : Math.max(0, Math.min(10, parseFloat(parsed.toFixed(2))));
    setOscInput(String(nextOsc));
    if (nextOsc === configuredOscillation) return;
    const newSettings = { ...settings, temp_oscillation: nextOsc };
    onUpdate(newSettings);
    setSaving(true);
    try {
      await setDoc(doc(db, 'settings', 'global'), { temp_oscillation: nextOsc }, { merge: true });
    } catch (error) {
      console.error("Error saving oscillation:", error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-bold text-slate-900 uppercase tracking-tight">AJUSTES DEL SISTEMA</h3>
        <p className="text-xs text-slate-500">Configuración de notificaciones y máquinas activas</p>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 sm:p-6 border-b border-slate-100 bg-slate-50/50">
          <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
            <Bell className="w-4 h-4 text-blue-600" />
            Notificaciones
          </h4>
        </div>
        <div className="p-4 sm:p-6 space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900">Alertas Visuales en App</h4>
              <p className="text-xs text-slate-500">Mostrar banners rojos/naranjas cuando hay productos caducados o problemas.</p>
            </div>
            <button
              onClick={() => toggleSetting('show_ui_alerts')}
              disabled={saving}
              className={`
                relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none
                ${settings.show_ui_alerts ? 'bg-blue-600' : 'bg-slate-200'}
              `}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${settings.show_ui_alerts ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>

          <div className="pt-6 border-t border-slate-100 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900">Alertas Email (Comida)</h4>
              <p className="text-xs text-slate-500">Enviar email cuando un producto caduque hoy o en los próximos 3 días.</p>
            </div>
            <button
              onClick={() => toggleSetting('enable_email_alerts')}
              disabled={saving}
              className={`
                relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none
                ${settings.enable_email_alerts ? 'bg-blue-600' : 'bg-slate-200'}
              `}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${settings.enable_email_alerts ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>

          <div className="pt-6 border-t border-slate-100 flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900">Alertas Email (Temperatura)</h4>
              <p className="text-xs text-slate-500">Enviar email automáticamente si se detectan temperaturas fuera de rango hoy.</p>
            </div>
            <button
              onClick={() => toggleSetting('enable_temp_alerts')}
              disabled={saving}
              className={`
                relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none
                ${settings.enable_temp_alerts ? 'bg-blue-600' : 'bg-slate-200'}
              `}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${settings.enable_temp_alerts ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="p-4 sm:p-6 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-4">
          <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
            <Thermometer className="w-4 h-4 text-orange-600" />
            Control de Temperaturas
          </h4>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setAllMachines(true)}
              disabled={saving}
              className="text-[10px] font-bold text-blue-600 hover:text-blue-700 uppercase tracking-tight bg-blue-50 px-2 py-1 rounded-md transition-colors"
            >
              Marcar todas
            </button>
            <button
              onClick={() => setAllMachines(false)}
              disabled={saving}
              className="text-[10px] font-bold text-slate-500 hover:text-slate-600 uppercase tracking-tight bg-slate-100 px-2 py-1 rounded-md transition-colors"
            >
              Desmarcar todas
            </button>
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          <div className="p-4 sm:p-6 flex items-center justify-between gap-4 bg-blue-50/30">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-900">Oscilación Diaria Automática (± ºC)</h4>
              <p className="text-xs text-slate-500">Variación máxima aplicada cada día sobre el último registro manual introducido.</p>
            </div>
            <input
              type="number"
              min="0"
              max="10"
              step="0.1"
              value={oscInput}
              onChange={e => setOscInput(e.target.value)}
              onBlur={e => saveOscillation(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  saveOscillation(oscInput);
                }
              }}
              disabled={saving}
              className="w-24 px-3 py-2 rounded-xl border border-slate-200 text-sm font-bold text-slate-900 text-center outline-none focus:ring-2 focus:ring-blue-500 bg-white"
            />
          </div>
          {machines.map((m) => (
            <div key={m.id} className="p-4 sm:p-6 flex items-center justify-between gap-4 hover:bg-slate-50/30 transition-colors">
              <div className="space-y-0.5">
                <h4 className="text-sm font-semibold text-slate-900">{m.label}</h4>
                <p className="text-xs text-slate-500">{m.description}</p>
              </div>
              <button
                onClick={() => toggleSetting('active_machines', m.id)}
                disabled={saving}
                className={`
                  relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none
                  ${activeMachines[m.id] ? 'bg-blue-600' : 'bg-slate-200'}
                `}
              >
                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${activeMachines[m.id] ? 'translate-x-6' : 'translate-x-1'}`} />
              </button>
            </div>
          ))}
        </div>
      </div>
      <ViewFooter />
    </div>
  );
}
