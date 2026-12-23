const express = require("express");
const { Pool } = require("pg");
const cors = require("cors");

const app = express();

app.use(cors());

const pool = new Pool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  connectionTimeoutMillis: 2000,
});

// Without this handler, a database restart would crash the process.
pool.on("error", (err) => console.error("Idle database connection lost:", err.message));

// Liveness: the process answers. No database check, a restart wouldn't fix the database.
app.get("/healthz", (req, res) => {
  res.json({ status: "ok" });
});

// Readiness: the pod gets traffic only while it can reach the database.
app.get("/readyz", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ready" });
  } catch (err) {
    console.error("Not ready:", err.message);
    res.status(503).json({ status: "not ready" });
  }
});

app.get("/", async (req, res) => {
  try {
    const result = await pool.query("SELECT NOW()");
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

const server = app.listen(3000, () => console.log("Backend running on port 3000"));

// Kubernetes sends SIGTERM before it removes a pod: finish open requests, then exit.
process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down");
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
});
