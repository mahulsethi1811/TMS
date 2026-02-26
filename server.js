const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const cors = require("cors");
const bodyParser = require("body-parser");

const app = express();
const port = 3000;

// Middleware - IMPORTANT: static files come AFTER API routes
app.use(cors());
app.use(bodyParser.json());

// Database Setup
const db = new sqlite3.Database("./tasks.db", (err) => {
  if (err) {
    console.error("Error opening database:", err.message);
  } else {
    console.log("Connected to the SQLite database.");
    createTables();
  }
});

function createTables() {
  db.serialize(() => {
    console.log("Creating tables...");
    // Users table
    db.run(`CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT UNIQUE NOT NULL,
            role TEXT CHECK(role IN ('manager', 'team_member')) NOT NULL,
            created_by TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

    // Seed default guest user
    db.run(
      "INSERT OR IGNORE INTO users (name, email, role, created_by) VALUES (?, ?, ?, ?)",
      ["Guest User", "guest@example.com", "team_member", "System"],
      (err) => {
        if (!err) console.log("Guest user registration check complete.");
      }
    );

    // Tasks table
    db.run(`CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            title TEXT NOT NULL,
            description TEXT,
            action_items TEXT,
            status TEXT CHECK(status IN ('planned', 'todo', 'inprogress', 'pending', 'completed')) DEFAULT 'todo',
            type TEXT CHECK(type IN ('team', 'personal')) DEFAULT 'personal',
            priority TEXT CHECK(priority IN ('normal', 'important', 'warning')) DEFAULT 'normal',
            created_by INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (created_by) REFERENCES users (id)
        )`);

    // Migration for older DBs
    db.run("ALTER TABLE tasks ADD COLUMN action_items TEXT", () => {});
    db.run("ALTER TABLE tasks ADD COLUMN priority TEXT DEFAULT 'normal'", () => {
        db.run("UPDATE tasks SET priority = 'normal' WHERE priority IS NULL OR priority = 'undefined' OR priority = 'UNDEFINED'");
    });
    // Migration: add 'planned' support (noop if already supported)
    db.run("UPDATE tasks SET status = 'todo' WHERE status NOT IN ('planned','todo','inprogress','pending','completed')", () => {});

    // Task Assignments table
    db.run(`CREATE TABLE IF NOT EXISTS task_assignments (
            task_id INTEGER,
            user_id INTEGER,
            PRIMARY KEY (task_id, user_id),
            FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )`);



    // Comments table
    db.run(`CREATE TABLE IF NOT EXISTS comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER,
            user_id INTEGER,
            comment TEXT NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (task_id) REFERENCES tasks (id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )`);

    // Notifications table
    db.run(`CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            content TEXT NOT NULL,
            type TEXT DEFAULT 'info',
            is_read INTEGER DEFAULT 0,
            link_id INTEGER,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )`);

    console.log("Table creation sequence complete.");
  });
}

// --- USER API ---

// POST /login
app.post("/login", (req, res) => {
  let { email } = req.body;
  console.log("Login attempt for email:", email);
  if (!email) return res.status(400).json({ error: "Email is required" });
  email = email.trim().toLowerCase();
  console.log("Sanitized email:", email);

  db.get(`SELECT * FROM users WHERE email = ?`, [email], (err, user) => {
    if (err) {
      console.error("Login database error:", err.message);
      return res.status(500).json({ error: err.message });
    }
    
    if (!user) {
      if (email === "guest@example.com" || email === "admin@example.com") {
        console.log("Default user not found, creating on the fly...");
        db.run(
          "INSERT INTO users (name, email, role, created_by) VALUES (?, ?, ?, ?)",
          ["Guest User", email, "team_member", "System"],
          function(err) {
            if (err) {
              console.error("Error creating user on the fly:", err.message);
              return res.status(404).json({ error: "User not found and could not be created" });
            }
            // Now fetch the newly created user
            db.get(`SELECT * FROM users WHERE id = ?`, [this.lastID], (e, newUser) => {
              console.log("User created and logged in successfully!");
              res.json(newUser);
            });
          }
        );
        return; // Wait for creation
      }
      
      console.warn("User not found in DB for email:", email);
      return res.status(404).json({ error: "User not found" });
    }
    
    console.log("Login successful for user:", user.name);
    res.json(user);
  });
});

// Debug endpoint
app.get("/debug/users", (req, res) => {
  db.all("SELECT * FROM users", [], (err, rows) => {
    res.json(rows);
  });
});

// POST /users/add
app.post("/users/add", (req, res) => {
  const { name, email, role, created_by } = req.body;
  if (!name || !email || !role) {
    return res
      .status(400)
      .json({ error: "Name, email, and role are required" });
  }
  const sql = `INSERT INTO users (name, email, role, created_by) VALUES (?, ?, ?, ?)`;
  db.run(sql, [name, email, role, created_by], function (err) {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json({ id: this.lastID, message: "User added successfully" });
  });
});

// GET /users
app.get("/users", (req, res) => {
  db.all(`SELECT * FROM users`, [], (err, rows) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(rows);
  });
});

// --- NOTIFICATIONS API ---

app.get("/notifications/:userId", (req, res) => {
  const { userId } = req.params;
  db.all(
    "SELECT * FROM notifications WHERE user_id = ? ORDER BY timestamp DESC",
    [userId],
    (err, rows) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(rows);
    }
  );
});

app.put("/notifications/:id/read", (req, res) => {
  const { id } = req.params;
  db.run("UPDATE notifications SET is_read = 1 WHERE id = ?", [id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ message: "Marked as read" });
  });
});

// GET user summary (for profile popup)
app.get("/users/:id/summary", (req, res) => {
  const { id } = req.params;
  db.get(
    `SELECT 
      (SELECT COUNT(*) FROM task_assignments WHERE user_id = ?) as assigned_tasks,
      (SELECT COUNT(*) FROM tasks t JOIN task_assignments ta ON t.id = ta.task_id WHERE ta.user_id = ? AND t.status != 'completed') as pending_tasks`,
    [id, id],
    (err, summary) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json(summary);
    }
  );
});

// --- TASKS API ---

// POST /tasks
app.post("/tasks", (req, res) => {
  const { title, description, action_items, priority, status, type, created_by, assigned_to } =
    req.body; // assigned_to is an array of user IDs
  if (!title || !created_by) {
    return res.status(400).json({ error: "Title and created_by are required" });
  }

  db.run(
    `INSERT INTO tasks (title, description, action_items, priority, status, type, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [title, description, action_items, priority || "normal", status || "todo", type || "personal", created_by],
    function (err) {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      const taskId = this.lastID;

      if (assigned_to && Array.isArray(assigned_to) && assigned_to.length > 0) {
        const placeholders = assigned_to.map(() => "(?, ?)").join(",");
        const values = [];
        assigned_to.forEach((userId) => {
          values.push(taskId, userId);
          // NEW: Create Notification for assigned user
          db.run(
            "INSERT INTO notifications (user_id, content, type, link_id) VALUES (?, ?, ?, ?)",
            [
              userId,
              `You've been assigned to a new task: ${title}`,
              "assignment",
              taskId,
            ],
          );
        });
        db.run(
          `INSERT INTO task_assignments (task_id, user_id) VALUES ${placeholders}`,
          values,
          (err) => {
            if (err) {
              return res
                .status(400)
                .json({
                  error: "Task created, but assignment failed: " + err.message,
                });
            }
            res.json({
              id: taskId,
              message: "Task created and assigned successfully",
            });
          },
        );
      } else {
        res.json({ id: taskId, message: "Task created successfully" });
      }
    },
  );
});

// GET /tasks
app.get("/tasks", (req, res) => {
  const sql = `
        SELECT t.*, GROUP_CONCAT(u.name) as assigned_names, GROUP_CONCAT(u.id) as assigned_ids
        FROM tasks t
        LEFT JOIN task_assignments ta ON t.id = ta.task_id
        LEFT JOIN users u ON ta.user_id = u.id
        GROUP BY t.id
    `;
  db.all(sql, [], (err, rows) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    const tasks = rows.map((row) => ({
      ...row,
      assigned_to: row.assigned_ids
        ? row.assigned_ids.split(",").map((id) => parseInt(id))
        : [],
    }));
    res.json(tasks);
  });
});

// GET /tasks/status/:status
app.get("/tasks/status/:status", (req, res) => {
  const { status } = req.params;
  const sql = `
        SELECT t.*, GROUP_CONCAT(u.name) as assigned_names, GROUP_CONCAT(u.id) as assigned_ids
        FROM tasks t
        LEFT JOIN task_assignments ta ON t.id = ta.task_id
        LEFT JOIN users u ON ta.user_id = u.id
        WHERE t.status = ?
        GROUP BY t.id
    `;
  db.all(sql, [status], (err, rows) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    const tasks = rows.map((row) => ({
      ...row,
      assigned_to: row.assigned_ids
        ? row.assigned_ids.split(",").map((id) => parseInt(id))
        : [],
    }));
    res.json(tasks);
  });
});

// PUT /tasks/:id/status
app.put("/tasks/:id/status", (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  if (!status) {
    return res.status(400).json({ error: "Status is required" });
  }
  db.run(
    `UPDATE tasks SET status = ? WHERE id = ?`,
    [status, id],
    function (err) {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      res.json({ message: "Task status updated" });
    },
  );
});

// PUT /tasks/:id/move-to-team
app.put("/tasks/:id/move-to-team", (req, res) => {
  const { id } = req.params;
  db.run(`UPDATE tasks SET type = 'team' WHERE id = ?`, [id], function (err) {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json({ message: "Task moved to team type" });
  });
});

// POST /tasks/:id/forfeit
app.post("/tasks/:id/forfeit", (req, res) => {
  const { id } = req.params;
  const { user_id, user_name, reason } = req.body;
  
  // Remove assignment
  db.run(`DELETE FROM task_assignments WHERE task_id = ? AND user_id = ?`, [id, user_id], function(err) {
    if (err) return res.status(400).json({ error: err.message });
    
    // Add forfeit comment
    db.run(`INSERT INTO comments (task_id, user_id, comment) VALUES (?, ?, ?)`, 
           [id, user_id, `[FORFEIT] ${user_name} has withdrawn from this task. Reason: ${reason}`]);
    
    db.run(`INSERT INTO comments (task_id, user_id, comment) VALUES (?, ?, ?)`, 
           [id, user_id, `[FORFEIT] ${user_name} has withdrawn from this task. Reason: ${reason}`]);
    
    res.json({ message: "Successfully withdrawn from task" });
  });
});

// POST /tasks/:id/join
app.post("/tasks/:id/join", (req, res) => {
  const { id } = req.params; // task_id
  const { user_id, user_name } = req.body;
  
  // Check if already assigned
  db.get("SELECT 1 FROM task_assignments WHERE task_id = ? AND user_id = ?", [id, user_id], (err, row) => {
      if (row) return res.status(400).json({ error: "Already assigned to this task" });
      
      db.run(`INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)`, [id, user_id], function(err) {
        if (err) return res.status(400).json({ error: err.message });
        
        // Add join comment
        db.run(`INSERT INTO comments (task_id, user_id, comment) VALUES (?, ?, ?)`, 
               [id, user_id, `[JOIN] ${user_name} has joined this task.`]);
               
        res.json({ message: "Successfully joined task" });
      });
  });
});

// PUT /tasks/:id/assignments
app.put("/tasks/:id/assignments", (req, res) => {
  const taskId = req.params.id;
  const { assigned_to } = req.body;
  
  console.log(`Manual update for task ${taskId}. New team:`, assigned_to);

  if (!Array.isArray(assigned_to)) {
    return res.status(400).json({ error: "assigned_to must be an array" });
  }

  // Clear existing
  db.run(`DELETE FROM task_assignments WHERE task_id = ?`, [taskId], (err) => {
    if (err) {
      console.error("Delete error:", err);
      return res.status(500).json({ error: "Failed to clear old team" });
    }

    if (assigned_to.length === 0) {
      return res.json({ message: "Team cleared" });
    }

    // Insert new
    const placeholders = assigned_to.map(() => "(?, ?)").join(",");
    const values = [];
    assigned_to.forEach(uid => values.push(taskId, uid));
    
    db.run(`INSERT INTO task_assignments (task_id, user_id) VALUES ${placeholders}`, values, (err2) => {
      if (err2) {
        console.error("Insert error:", err2);
        return res.status(500).json({ error: "Failed to add new members" });
      }
      res.json({ message: "Team updated successfully" });
    });
  });
});

// --- COMMENTS API ---

// POST /comments
app.post("/comments", (req, res) => {
  const { task_id, user_id, comment } = req.body;
  if (!task_id || !user_id || !comment) {
    return res
      .status(400)
      .json({ error: "task_id, user_id, and comment are required" });
  }
  db.run(
    `INSERT INTO comments (task_id, user_id, comment) VALUES (?, ?, ?)`,
    [task_id, user_id, comment],
    function (err) {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      res.json({ id: this.lastID, message: "Comment added" });
    },
  );
});

// GET /comments/:taskId
app.get("/comments/:taskId", (req, res) => {
  const { taskId } = req.params;
  const sql = `
        SELECT c.*, u.name as user_name 
        FROM comments c 
        JOIN users u ON c.user_id = u.id 
        WHERE c.task_id = ? 
        ORDER BY c.timestamp ASC
    `;
  db.all(sql, [taskId], (err, rows) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(rows);
  });
});

// --- DASHBOARD API ---

// GET /dashboard/task-status
app.get("/dashboard/task-status", (req, res) => {
  db.all(
    `SELECT status, COUNT(*) as count FROM tasks GROUP BY status`,
    [],
    (err, rows) => {
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      res.json(rows);
    },
  );
});

// GET /dashboard/contributors
app.get("/dashboard/contributors", (req, res) => {
  const sql = `
        SELECT u.name, COUNT(ta.task_id) as tasks_assigned 
        FROM users u 
        LEFT JOIN task_assignments ta ON u.id = ta.user_id 
        GROUP BY u.id 
        ORDER BY tasks_assigned DESC
    `;
  db.all(sql, [], (err, rows) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    res.json(rows);
  });
});

// Serve static files AFTER all API routes
app.use(express.static('public'));

// Catch-all for undefined API routes (returns JSON, not HTML)
app.use((req, res) => {
    if (req.method !== 'GET') {
        return res.status(404).json({ error: `Route not found: ${req.method} ${req.url}` });
    }
    // For GET requests, let static handler deal with it or 404
    res.status(404).json({ error: "Not found" });
});

// Final Error Handler
app.use((err, req, res, next) => {
    console.error("GLOBAL ERROR:", err.stack);
    res.status(500).json({ error: "Internal Server Error", detail: err.message });
});

app.listen(port, () => {
  console.log(`Task Management Backend running at http://localhost:${port}`);
}).on('error', (err) => {
    console.error("CRITICAL SERVER ERROR:", err.message);
    if (err.code === 'EADDRINUSE') {
        console.error(`Port ${port} is already in use. Please kill the process using that port.`);
        process.exit(1);
    }
});
