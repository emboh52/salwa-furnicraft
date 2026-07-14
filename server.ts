import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";

const DB_FILE = path.join(process.cwd(), "data", "db.json");

// Helper to read database
function readDb() {
  try {
    if (!fs.existsSync(DB_FILE)) {
      // Ensure folder exists
      fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
      fs.writeFileSync(DB_FILE, JSON.stringify({
        orders: [],
        pengeluaran_kayu: [],
        pengeluaran_bahan: [],
        ongkos_yudha: [],
        ongkos_tegis: [],
        kas: [],
        settings: {
          namaUsaha: "Salwa Furnicraft",
          logo: "https://images.unsplash.com/photo-1540518614846-7eded433c457?q=80&w=200&auto=format&fit=crop",
          alamat: "Jl. Jepara - Kudus, Batealit, Jepara, Jawa Tengah",
          noHp: "0823-1456-9988",
          email: "salwafurnicraft@gmail.com",
          website: "www.salwafurnicraft.com",
          instagram: "@salwa_furnicraft",
          namaBank: "BRI",
          nomorRekening: "123-456-789",
          atasNama: "Salwa",
          folderGoogleDrive: ""
        }
      }, null, 2));
    }
    const data = fs.readFileSync(DB_FILE, "utf-8");
    return JSON.parse(data);
  } catch (err) {
    console.error("Error reading database:", err);
    return {};
  }
}

// Helper to write database
function writeDb(data: any) {
  try {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error("Error writing database:", err);
  }
}

// Helper to regenerate running balance in KAS
function updateKasRunningBalance(db: any) {
  // Sort kas by date first
  db.kas.sort((a: any, b: any) => new Date(a.tanggal).getTime() - new Date(b.tanggal).getTime());
  
  let runningBalance = 0;
  db.kas = db.kas.map((entry: any) => {
    runningBalance += (Number(entry.kasMasuk) || 0) - (Number(entry.kasKeluar) || 0);
    return {
      ...entry,
      saldo: runningBalance
    };
  });
  return db;
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  app.get("/api/db", (req, res) => {
    const db = readDb();
    res.json(db);
  });

  // Orders CRUD
  app.post("/api/orders", (req, res) => {
    const db = readDb();
    const newOrder = req.body;
    
    // Auto-generate ID if missing
    newOrder.id = `ORD-${Date.now()}`;
    
    // Auto-generate invoice number if missing
    if (!newOrder.invoiceNo) {
      const year = new Date(newOrder.tanggal || Date.now()).getFullYear();
      const sameYearOrders = db.orders.filter((o: any) => o.invoiceNo && o.invoiceNo.startsWith(`INV-${year}-`));
      let maxSeq = 0;
      sameYearOrders.forEach((o: any) => {
        const parts = o.invoiceNo.split("-");
        const seq = parseInt(parts[parts.length - 1], 10);
        if (seq > maxSeq) maxSeq = seq;
      });
      const nextSeq = String(maxSeq + 1).padStart(4, "0");
      newOrder.invoiceNo = `INV-${year}-${nextSeq}`;
    }

    // Auto-calculate total & remaining
    newOrder.qty = Number(newOrder.qty) || 1;
    newOrder.harga = Number(newOrder.harga) || 0;
    newOrder.total = newOrder.qty * newOrder.harga;
    newOrder.dp = Number(newOrder.dp) || 0;
    newOrder.sisa = Math.max(0, newOrder.total - newOrder.dp);

    db.orders.push(newOrder);

    // Auto log DP to Cash Flow (Kas) if DP > 0
    if (newOrder.dp > 0) {
      db.kas.push({
        id: `KAS-${Date.now()}-DP`,
        tanggal: newOrder.tanggal,
        sumber: `DP Order ${newOrder.customer} (${newOrder.produk})`,
        referensi: newOrder.invoiceNo,
        kasMasuk: newOrder.dp,
        kasKeluar: 0,
        saldo: 0 // Will be recalculated
      });
    }

    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, order: newOrder });
  });

  app.put("/api/orders/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;

    const idx = db.orders.findIndex((o: any) => o.id === id);
    if (idx !== -1) {
      const oldOrder = db.orders[idx];
      
      // Keep immutable parts
      updated.id = oldOrder.id;
      updated.invoiceNo = oldOrder.invoiceNo;

      // Recalculate
      updated.qty = Number(updated.qty) || 1;
      updated.harga = Number(updated.harga) || 0;
      updated.total = updated.qty * updated.harga;
      updated.dp = Number(updated.dp) || 0;
      updated.sisa = Math.max(0, updated.total - updated.dp);

      db.orders[idx] = updated;

      // Update associated Kas entries for this invoice
      db.kas = db.kas.filter((k: any) => !(k.referensi === oldOrder.invoiceNo && k.sumber.startsWith("DP Order")));
      
      if (updated.dp > 0) {
        db.kas.push({
          id: `KAS-${Date.now()}-DP`,
          tanggal: updated.tanggal,
          sumber: `DP Order ${updated.customer} (${updated.produk})`,
          referensi: updated.invoiceNo,
          kasMasuk: updated.dp,
          kasKeluar: 0,
          saldo: 0
        });
      }

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, order: updated });
    } else {
      res.status(404).json({ error: "Order not found" });
    }
  });

  app.delete("/api/orders/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.orders.findIndex((o: any) => o.id === id);
    if (idx !== -1) {
      const order = db.orders[idx];
      db.orders.splice(idx, 1);
      
      // Remove associated Kas entries
      db.kas = db.kas.filter((k: any) => k.referensi !== order.invoiceNo);

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Order not found" });
    }
  });

  // Pengeluaran Kayu CRUD
  app.post("/api/pengeluaran_kayu", (req, res) => {
    const db = readDb();
    const entry = req.body;
    entry.id = `PK-${Date.now()}`;
    entry.qty = Number(entry.qty) || 0;
    entry.harga = Number(entry.harga) || 0;
    entry.total = entry.qty * entry.harga;

    db.pengeluaran_kayu.push(entry);

    // Auto log to Kas
    db.kas.push({
      id: `KAS-${Date.now()}-PK`,
      tanggal: entry.tanggal,
      sumber: `Pembelian Kayu: ${entry.jenisKayu} (${entry.supplier})`,
      referensi: entry.id,
      kasMasuk: 0,
      kasKeluar: entry.total,
      saldo: 0
    });

    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, data: entry });
  });

  app.put("/api/pengeluaran_kayu/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;
    const idx = db.pengeluaran_kayu.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      updated.id = id;
      updated.qty = Number(updated.qty) || 0;
      updated.harga = Number(updated.harga) || 0;
      updated.total = updated.qty * updated.harga;

      db.pengeluaran_kayu[idx] = updated;

      // Update associated Kas
      db.kas = db.kas.filter((k: any) => k.referensi !== id);
      db.kas.push({
        id: `KAS-${Date.now()}-PK`,
        tanggal: updated.tanggal,
        sumber: `Pembelian Kayu: ${updated.jenisKayu} (${updated.supplier})`,
        referensi: id,
        kasMasuk: 0,
        kasKeluar: updated.total,
        saldo: 0
      });

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, data: updated });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  app.delete("/api/pengeluaran_kayu/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.pengeluaran_kayu.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      db.pengeluaran_kayu.splice(idx, 1);
      db.kas = db.kas.filter((k: any) => k.referensi !== id);

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  // Pengeluaran Bahan CRUD
  app.post("/api/pengeluaran_bahan", (req, res) => {
    const db = readDb();
    const entry = req.body;
    entry.id = `PB-${Date.now()}`;
    entry.qty = Number(entry.qty) || 0;
    entry.harga = Number(entry.harga) || 0;
    entry.total = entry.qty * entry.harga;

    db.pengeluaran_bahan.push(entry);

    // Auto log to Kas
    db.kas.push({
      id: `KAS-${Date.now()}-PB`,
      tanggal: entry.tanggal,
      sumber: `Pembelian Bahan: ${entry.namaBarang} (${entry.kategori})`,
      referensi: entry.id,
      kasMasuk: 0,
      kasKeluar: entry.total,
      saldo: 0
    });

    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, data: entry });
  });

  app.put("/api/pengeluaran_bahan/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;
    const idx = db.pengeluaran_bahan.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      updated.id = id;
      updated.qty = Number(updated.qty) || 0;
      updated.harga = Number(updated.harga) || 0;
      updated.total = updated.qty * updated.harga;

      db.pengeluaran_bahan[idx] = updated;

      // Update associated Kas
      db.kas = db.kas.filter((k: any) => k.referensi !== id);
      db.kas.push({
        id: `KAS-${Date.now()}-PB`,
        tanggal: updated.tanggal,
        sumber: `Pembelian Bahan: ${updated.namaBarang} (${updated.kategori})`,
        referensi: id,
        kasMasuk: 0,
        kasKeluar: updated.total,
        saldo: 0
      });

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, data: updated });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  app.delete("/api/pengeluaran_bahan/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.pengeluaran_bahan.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      db.pengeluaran_bahan.splice(idx, 1);
      db.kas = db.kas.filter((k: any) => k.referensi !== id);

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  // Ongkos Yudha CRUD
  app.post("/api/ongkos_yudha", (req, res) => {
    const db = readDb();
    const entry = req.body;
    entry.id = `OY-${Date.now()}`;
    entry.ongkos = Number(entry.ongkos) || 0;
    entry.kasbon = Number(entry.kasbon) || 0;
    entry.dibayar = Number(entry.dibayar) || 0;
    entry.sisa = Math.max(0, entry.ongkos - entry.kasbon - entry.dibayar);

    db.ongkos_yudha.push(entry);

    // Auto log to Kas (both kasbon and paid are cash outflows)
    const totalOut = entry.kasbon + entry.dibayar;
    if (totalOut > 0) {
      db.kas.push({
        id: `KAS-${Date.now()}-OY`,
        tanggal: entry.tanggal,
        sumber: `Ongkos Yudha: ${entry.pekerjaan} (Kasbon: ${entry.kasbon}, Bayar: ${entry.dibayar})`,
        referensi: entry.id,
        kasMasuk: 0,
        kasKeluar: totalOut,
        saldo: 0
      });
    }

    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, data: entry });
  });

  app.put("/api/ongkos_yudha/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;
    const idx = db.ongkos_yudha.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      updated.id = id;
      updated.ongkos = Number(updated.ongkos) || 0;
      updated.kasbon = Number(updated.kasbon) || 0;
      updated.dibayar = Number(updated.dibayar) || 0;
      updated.sisa = Math.max(0, updated.ongkos - updated.kasbon - updated.dibayar);

      db.ongkos_yudha[idx] = updated;

      // Update Kas
      db.kas = db.kas.filter((k: any) => k.referensi !== id);
      const totalOut = updated.kasbon + updated.dibayar;
      if (totalOut > 0) {
        db.kas.push({
          id: `KAS-${Date.now()}-OY`,
          tanggal: updated.tanggal,
          sumber: `Ongkos Yudha: ${updated.pekerjaan} (Kasbon: ${updated.kasbon}, Bayar: ${updated.dibayar})`,
          referensi: id,
          kasMasuk: 0,
          kasKeluar: totalOut,
          saldo: 0
        });
      }

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, data: updated });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  app.delete("/api/ongkos_yudha/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.ongkos_yudha.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      db.ongkos_yudha.splice(idx, 1);
      db.kas = db.kas.filter((k: any) => k.referensi !== id);

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  // Ongkos Tegis CRUD
  app.post("/api/ongkos_tegis", (req, res) => {
    const db = readDb();
    const entry = req.body;
    entry.id = `OT-${Date.now()}`;
    entry.ongkos = Number(entry.ongkos) || 0;
    entry.kasbon = Number(entry.kasbon) || 0;
    entry.dibayar = Number(entry.dibayar) || 0;
    entry.sisa = Math.max(0, entry.ongkos - entry.kasbon - entry.dibayar);

    db.ongkos_tegis.push(entry);

    // Auto log to Kas
    const totalOut = entry.kasbon + entry.dibayar;
    if (totalOut > 0) {
      db.kas.push({
        id: `KAS-${Date.now()}-OT`,
        tanggal: entry.tanggal,
        sumber: `Ongkos Pak Tegis: ${entry.pekerjaan} (Kasbon: ${entry.kasbon}, Bayar: ${entry.dibayar})`,
        referensi: entry.id,
        kasMasuk: 0,
        kasKeluar: totalOut,
        saldo: 0
      });
    }

    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, data: entry });
  });

  app.put("/api/ongkos_tegis/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;
    const idx = db.ongkos_tegis.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      updated.id = id;
      updated.ongkos = Number(updated.ongkos) || 0;
      updated.kasbon = Number(updated.kasbon) || 0;
      updated.dibayar = Number(updated.dibayar) || 0;
      updated.sisa = Math.max(0, updated.ongkos - updated.kasbon - updated.dibayar);

      db.ongkos_tegis[idx] = updated;

      // Update Kas
      db.kas = db.kas.filter((k: any) => k.referensi !== id);
      const totalOut = updated.kasbon + updated.dibayar;
      if (totalOut > 0) {
        db.kas.push({
          id: `KAS-${Date.now()}-OT`,
          tanggal: updated.tanggal,
          sumber: `Ongkos Pak Tegis: ${updated.pekerjaan} (Kasbon: ${updated.kasbon}, Bayar: ${updated.dibayar})`,
          referensi: id,
          kasMasuk: 0,
          kasKeluar: totalOut,
          saldo: 0
        });
      }

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, data: updated });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  app.delete("/api/ongkos_tegis/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.ongkos_tegis.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      db.ongkos_tegis.splice(idx, 1);
      db.kas = db.kas.filter((k: any) => k.referensi !== id);

      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  // Direct Kas CRUD
  app.post("/api/kas", (req, res) => {
    const db = readDb();
    const entry = req.body;
    entry.id = `KAS-${Date.now()}-MANUAL`;
    entry.kasMasuk = Number(entry.kasMasuk) || 0;
    entry.kasKeluar = Number(entry.kasKeluar) || 0;
    
    db.kas.push(entry);
    
    updateKasRunningBalance(db);
    writeDb(db);
    res.json({ success: true, data: entry });
  });

  app.put("/api/kas/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const updated = req.body;
    const idx = db.kas.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      updated.id = id;
      updated.kasMasuk = Number(updated.kasMasuk) || 0;
      updated.kasKeluar = Number(updated.kasKeluar) || 0;
      
      db.kas[idx] = updated;
      
      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true, data: updated });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  app.delete("/api/kas/:id", (req, res) => {
    const db = readDb();
    const id = req.params.id;
    const idx = db.kas.findIndex((x: any) => x.id === id);
    if (idx !== -1) {
      db.kas.splice(idx, 1);
      
      updateKasRunningBalance(db);
      writeDb(db);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: "Not found" });
    }
  });

  // Settings PUT
  app.put("/api/settings", (req, res) => {
    const db = readDb();
    db.settings = {
      ...db.settings,
      ...req.body
    };
    writeDb(db);
    res.json({ success: true, settings: db.settings });
  });

  // Serve static UI / Dev Server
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
