import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import nodemailer from "nodemailer";
import { initializeApp } from "firebase/app";
import { 
  getFirestore, 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  getDoc 
} from "firebase/firestore";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Load Firebase Config
  const configPath = path.join(process.cwd(), "firebase-applet-config.json");
  let firebaseConfig = {};
  if (fs.existsSync(configPath)) {
    firebaseConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  }

  // Initialize Firebase Client SDK for backend operations
  // This uses the API key and is subject to Firestore rules
  const firebaseApp = initializeApp(firebaseConfig);
  const db = getFirestore(firebaseApp, (firebaseConfig as any).firestoreDatabaseId);

  // API Route for Temperature Alerts
  app.post("/api/check-alerts", async (req, res) => {
    try {
      const { adminEmail } = req.body;
      if (!adminEmail) {
        return res.status(400).json({ error: "Admin email is required" });
      }

      // Check if alerts are enabled
      const settingsSnap = await getDoc(doc(db, "settings", "global"));
      const settings = settingsSnap.exists() ? settingsSnap.data() || {} : {};
      
      if (!settings.enable_temp_alerts) {
        return res.json({ status: "Temperature alerts disabled in settings" });
      }

      // Get today's date string
      const today = new Date().toISOString().split('T')[0];
      
      const q = query(collection(db, "temperature_records"), where("date", "==", today));
      const snap = await getDocs(q);
      
      const alerts: string[] = [];
      snap.forEach(docSnap => {
        const data = docSnap.data();
        if (data.vending_temp !== null && data.vending_temp !== undefined && data.vending_temp > 4) {
          alerts.push(`M. Comidas: ${data.vending_temp}°C (Máx 4°C)`);
        }
        if (data.jofemar_temp !== null && data.jofemar_temp !== undefined && data.jofemar_temp > 4) {
          alerts.push(`M. Jofemar: ${data.jofemar_temp}°C (Máx 4°C)`);
        }
        if (data.freezer_temp !== null && data.freezer_temp !== undefined && data.freezer_temp > -18) {
          alerts.push(`Arcón (A): ${data.freezer_temp}°C (Máx -18°C)`);
        }
        if (data.freezer_b_temp !== null && data.freezer_b_temp !== undefined && data.freezer_b_temp > -18) {
          alerts.push(`Arcón (B): ${data.freezer_b_temp}°C (Máx -18°C)`);
        }
        if (data.combo_frigo_temp !== null && data.combo_frigo_temp !== undefined && data.combo_frigo_temp > 4) {
          alerts.push(`Combo Frigo: ${data.combo_frigo_temp}°C (Máx 4°C)`);
        }
        if (data.combo_congelador_temp !== null && data.combo_congelador_temp !== undefined && data.combo_congelador_temp > -18) {
          alerts.push(`Combo Congelador: ${data.combo_congelador_temp}°C (Máx -18°C)`);
        }
        if (data.corbero_frigo_temp !== null && data.corbero_frigo_temp !== undefined && data.corbero_frigo_temp > 4) {
          alerts.push(`Combo Corberó Frigo: ${data.corbero_frigo_temp}°C (Máx 4°C)`);
        }
        if (data.corbero_congelador_temp !== null && data.corbero_congelador_temp !== undefined && data.corbero_congelador_temp > -18) {
          alerts.push(`Combo Corberó Cong.: ${data.corbero_congelador_temp}°C (Máx -18°C)`);
        }
      });

      if (alerts.length > 0) {
        // Setup Nodemailer
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT || "587"),
          secure: process.env.SMTP_PORT === "465",
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });

        const mailOptions = {
          from: `"Alertas El Bosque Vending" <${process.env.SMTP_USER || 'alerts@vending.com'}>`,
          to: adminEmail,
          subject: "⚠️ Alerta de Temperatura - El Bosque Vending",
          text: `Se han detectado las siguientes anomalías en las temperaturas de hoy (${today}):\n\n${alerts.join("\n")}\n\nPor favor, revise las máquinas lo antes posible.`,
        };

        if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
          await transporter.sendMail(mailOptions);
          return res.json({ status: "Alerts sent", count: alerts.length, alerts });
        } else {
          console.warn("SMTP not configured. Alerts detected but not sent:", alerts);
          return res.json({ status: "Alerts detected but SMTP not configured", alerts });
        }
      }

      res.json({ status: "No alerts found" });
    } catch (error: any) {
      console.error("Alert check failed:", error);
      res.status(500).json({ 
        error: "Internal server error", 
        details: error.message, 
        code: error.code,
        debug: {
          projectId: (firebaseConfig as any).projectId,
          databaseId: (firebaseConfig as any).firestoreDatabaseId
        }
      });
    }
  });

  // API Route for Food Expiration Alerts
  app.post("/api/check-food-alerts", async (req, res) => {
    try {
      const { adminEmail } = req.body;
      if (!adminEmail) return res.status(400).json({ error: "Admin email is required" });

      // 1. Check if alerts are enabled in settings
      const settingsSnap = await getDoc(doc(db, "settings", "global"));
      const settings = settingsSnap.exists() ? settingsSnap.data() || {} : {};
      
      if (!settings.enable_email_alerts) {
        return res.json({ status: "Food alerts disabled in settings" });
      }

      // 2. Check for products expiring today or in the next 3 days
      const today = new Date();
      const threeDaysFromNow = new Date();
      threeDaysFromNow.setDate(today.getDate() + 3);
      
      const todayStr = today.toISOString().split('T')[0];
      const threeDaysStr = threeDaysFromNow.toISOString().split('T')[0];

      const q = query(
        collection(db, "vending_products"),
        where("expiry_date", ">=", todayStr),
        where("expiry_date", "<=", threeDaysStr)
      );
      const snap = await getDocs(q);
      
      const expiredToday: string[] = [];
      const expiringSoon: string[] = [];

      snap.forEach(docSnap => {
        const data = docSnap.data();
        const item = `${data.product} (Lote: ${data.lot}, Carril: ${data.lane || 'N/A'}, F. Cad: ${data.expiry_date})`;
        if (data.expiry_date === todayStr) {
          expiredToday.push(item);
        } else {
          expiringSoon.push(item);
        }
      });

      if (expiredToday.length > 0 || expiringSoon.length > 0) {
        const transporter = nodemailer.createTransport({
          host: process.env.SMTP_HOST,
          port: parseInt(process.env.SMTP_PORT || "587"),
          secure: process.env.SMTP_PORT === "465",
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
          },
        });

        let emailText = "";
        if (expiredToday.length > 0) {
          emailText += `⚠️ PRODUCTOS QUE CADUCAN HOY (${todayStr}):\n${expiredToday.join("\n")}\n\n`;
        }
        if (expiringSoon.length > 0) {
          emailText += `🔔 PRODUCTOS QUE CADUCAN PRÓXIMAMENTE (Próximos 3 días):\n${expiringSoon.join("\n")}\n\n`;
        }
        emailText += `Por favor, revise la máquina y retire o reponga los productos necesarios.`;

        const mailOptions = {
          from: `"Alertas El Bosque Vending" <${process.env.SMTP_USER || 'alerts@vending.com'}>`,
          to: adminEmail,
          subject: expiredToday.length > 0 ? "🚨 ALERTA CRÍTICA: Caducidad Hoy - El Bosque Vending" : "🔔 Aviso: Productos próximos a caducar - El Bosque Vending",
          text: emailText,
        };

        if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
          await transporter.sendMail(mailOptions);
          return res.json({ status: "Food alerts sent", critical: expiredToday.length, warning: expiringSoon.length });
        }
      }

      res.json({ status: "No food alerts needed" });
    } catch (error: any) {
      console.error("Food alert check failed:", error);
      res.status(500).json({ 
        error: "Internal server error", 
        details: error.message, 
        code: error.code,
        debug: {
          projectId: (firebaseConfig as any).projectId,
          databaseId: (firebaseConfig as any).firestoreDatabaseId
        }
      });
    }
  });

  // API Route to test SMTP configuration
  app.post("/api/test-smtp", async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) return res.status(400).json({ error: "Email is required" });

      if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
        return res.status(400).json({ error: "SMTP configuration missing in environment variables" });
      }

      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || "587"),
        secure: process.env.SMTP_PORT === "465",
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });

      await transporter.sendMail({
        from: `"Test Vending" <${process.env.SMTP_USER}>`,
        to: email,
        subject: "Prueba de Configuración SMTP - El Bosque Vending",
        text: "Si recibes este correo, la configuración SMTP es correcta y las alertas de temperatura están habilitadas.",
      });

      res.json({ status: "Test email sent successfully" });
    } catch (error: any) {
      console.error("SMTP Test failed:", error);
      res.status(500).json({ error: error.message || "Failed to send test email" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
