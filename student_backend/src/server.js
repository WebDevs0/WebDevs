//the setup reads the .env file that hold the datanase address
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../.env") });
require("dotenv").config({ path: path.join(__dirname, "../../.env") });
//loads the tool the server uses
const express = require("express"); //build the server 
const cors = require("cors"); // let the website talk to the server
const { Pool } = require("pg"); //connect to postgres database
const bcrypt = require("bcrypt"); //scramble the password
const jwt = require("jsonwebtoken"); //create a token to identify the user


const app = express();
app.use(cors());
app.use(express.json());

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const PORT = process.env.PORT || 5001; //connect the database andruns the server on port 5001 if no port is specified in the .env file
const JWT_SECRET = process.env.JWT_SECRET;


const CATEGORIES = ["account", "network", "hardware", "software", "other"];
const PRIORITIES = ["low", "medium", "high"];
const UNT_EMAIL = /^[a-z0-9._%+-]+@my\.unt\.edu$/; //only @my.unt.edu emails are allowed

// makes the token keeps the user signed in for 4h

function makeToken(user) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: "4h" });
}
// checks the login token. if it is good, req.user has the id, email and role of who is logged in
function requireLogin(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (err) {
    res.status(401).json({ error: "Please log in first" });
  }
}

//only lets in the roles listed
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Access denied" });
    }
    next();
  };
}

// send bacj the user withougt the password
function publicUser(u) {
  return { id: u.id, first_name: u.first_name, last_name: u.last_name, email: u.email, role: u.role };
}

//sign up. needs first and last name, a @my.unt.edu email typed twice, and a password
app.post("/api/auth/register", async (req, res) => {
  const firstName = (req.body.firstName || "").trim();
  const lastName = (req.body.lastName || "").trim();
  const email = (req.body.email || "").trim().toLowerCase();
  const confirmEmail = (req.body.confirmEmail || "").trim().toLowerCase();
  const password = req.body.password || "";

  if (!firstName || !lastName) {
    return res.status(400).json({ error: "First and last name are required" });
  }
  if (!UNT_EMAIL.test(email)) {
    return res.status(400).json({ error: "Email must be a @my.unt.edu address" });
  }
  if (email !== confirmEmail) {
    return res.status(400).json({ error: "Emails do not match" });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters" });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const result = await db.query(
      `INSERT INTO users (first_name, last_name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, 'student')
       RETURNING id, first_name, last_name, email, role`,
      [firstName, lastName, email, passwordHash]
    );
    const user = result.rows[0];
    res.status(201).json({ user: publicUser(user), token: makeToken(user) });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "An account with that email already exists" });
    }
    console.error(err.message);
    res.status(500).json({ error: "Could not create account" });
  }
});

//log in. checks the email and password and sends back a token
app.post("/api/auth/login", async (req, res) => {
  const email = (req.body.email || "").trim().toLowerCase();
  const password = req.body.password || "";

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }

  try {
    const result = await db.query(
      `SELECT id, first_name, last_name, email, role, password_hash FROM users WHERE email = $1`,
      [email]
    );
    const user = result.rows[0];
    //same message for wrong email or wrong password so nobody can tell which accounts exist
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    res.json({ user: publicUser(user), token: makeToken(user) });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: "Could not log in" });
  }
});

//dropdown options for the ticket form
app.get("/api/ticket-options", (req, res) => {
  res.json({ categories: CATEGORIES, priorities: PRIORITIES });
});

//tickets comes back newest first with name and email attached
app.get("/api/tickets", async (req, res) => {
  try {
    const result = await db.query(
      `SELECT t.id, t.title, t.description, t.category, t.priority, t.status, t.created_at, u.id AS requester_id, u.first_name || ' ' || u.last_name AS requester_name, u.email AS requester_email 
    FROM tickets t
    JOIN users u ON u.id = t.student_id
    ORDER BY t.created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: "Could not fetch tickets" });
  }
});

//student dashboard. Student can view their own tickets.
//endpoint GET/api/student-tickets
app.get("/api/student-tickets", requireLogin, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT id, title, description, category, priority, status, created_at
       FROM tickets
       WHERE student_id = $1
       ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: "Could not fetch student tickets" });
  }
});


  // Submit a ticket
app.post("/api/tickets", requireLogin, async (req, res) => {
  const title = (req.body.title || "").trim();
  const description = (req.body.description || "").trim();
  const category = req.body.category || "other";
  const priority = req.body.priority || "medium";

  if (!title || !description) {
    return res.status(400).json({ error: "Title and description are required" });
  }
  if (title.length > 200) {
    return res.status(400).json({ error: "Title must be 200 characters or less" });
  }
  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Invalid category" });
  }
  if (!PRIORITIES.includes(priority)) {
    return res.status(400).json({ error: "Invalid priority" });
  }

  try {
    const result = await db.query(
      `INSERT INTO tickets (student_id, title, description, category, priority)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [req.user.id, title, description, category, priority]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: "Could not save ticket" });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
