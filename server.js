const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const ORGANIZER_SECRET = process.env.ORGANIZER_SECRET || 'admin123';

const db = new Database('events.db');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    phone TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    date TEXT NOT NULL,
    location TEXT NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 50,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'confirmed', -- 'confirmed' | 'cancelled'
    registered_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
  );
`);


const eventCount = db.prepare('SELECT COUNT(*) AS count FROM events').get().count;
if (eventCount === 0) {
  const insertEvent = db.prepare(`
    INSERT INTO events (title, description, date, location, capacity)
    VALUES (?, ?, ?, ?, ?)
  `);
  insertEvent.run(
    'Cloud & Backend Architecture Bootcamp',
    'Hands-on workshop covering REST APIs, relational schemas, and scalable deployments.',
    '2026-12-15 10:00 AM',
    'Main Auditorium, Block A',
    60
  );
  insertEvent.run(
    'AI & Full-Stack Builder Hackathon 2026',
    '24-hour software product sprint focused on applied AI, cloud databases, and rapid prototyping.',
    '2026-12-20 09:00 AM',
    'Innovation Lab, Tech Park',
    100
  );
  insertEvent.run(
    'Open Source & Git Workflow Summit',
    'Deep dive into collaborative engineering, CI/CD pipelines, and clean commit histories.',
    '2026-12-28 02:00 PM',
    'Seminar Hall 2',
    40
  );
}


app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));


function requireOrganizer(req, res, next) {
  const authKey = req.headers['x-organizer-key'];
  if (authKey !== ORGANIZER_SECRET) {
    return res.status(401).json({ error: 'Unauthorized: Invalid organizer passkey.' });
  }
  next();
}

app.get('/api/events', (req, res) => {
  const events = db.prepare(`
    SELECT 
      e.*,
      COUNT(CASE WHEN r.status = 'confirmed' THEN 1 END) AS registered_count
    FROM events e
    LEFT JOIN registrations r ON e.id = r.event_id
    GROUP BY e.id
    ORDER BY e.date ASC
  `).all();

  res.json(events);
});


app.get('/api/events/:id', (req, res) => {
  const event = db.prepare(`
    SELECT 
      e.*,
      COUNT(CASE WHEN r.status = 'confirmed' THEN 1 END) AS registered_count
    FROM events e
    LEFT JOIN registrations r ON e.id = r.event_id
    WHERE e.id = ?
    GROUP BY e.id
  `).get(req.params.id);

  if (!event) {
    return res.status(404).json({ error: 'Event not found.' });
  }

  const attendees = db.prepare(`
    SELECT r.id AS registration_id, u.name, u.email, r.status, r.registered_at
    FROM registrations r
    JOIN users u ON r.user_id = u.id
    WHERE r.event_id = ? AND r.status = 'confirmed'
    ORDER BY r.registered_at DESC
  `).all(req.params.id);

  res.json({ ...event, attendees });
});


app.post('/api/events', requireOrganizer, (req, res) => {
  const { title, description, date, location, capacity } = req.body;

  if (!title || !description || !date || !location) {
    return res.status(400).json({ error: 'Title, description, date, and location are required.' });
  }

  const parsedCapacity = parseInt(capacity, 10) || 50;
  const info = db.prepare(`
    INSERT INTO events (title, description, date, location, capacity)
    VALUES (?, ?, ?, ?, ?)
  `).run(title.trim(), description.trim(), date.trim(), location.trim(), parsedCapacity);

  const created = db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ message: 'Event created successfully.', event: created });
});


app.post('/api/registrations', (req, res) => {
  const { name, email, phone, eventId } = req.body;

  if (!name || !email || !eventId) {
    return res.status(400).json({ error: 'Name, email, and eventId are required.' });
  }

  const normalizedEmail = email.trim().toLowerCase();

  const event = db.prepare(`
    SELECT 
      e.*,
      COUNT(CASE WHEN r.status = 'confirmed' THEN 1 END) AS registered_count
    FROM events e
    LEFT JOIN registrations r ON e.id = r.event_id
    WHERE e.id = ?
    GROUP BY e.id
  `).get(eventId);

  if (!event) {
    return res.status(404).json({ error: 'Selected event does not exist.' });
  }

  if (event.registered_count >= event.capacity) {
    return res.status(400).json({ error: 'Sorry, this event has reached full capacity.' });
  }

  let user = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
  if (!user) {
    const userInsert = db.prepare('INSERT INTO users (name, email, phone) VALUES (?, ?, ?)')
      .run(name.trim(), normalizedEmail, phone ? phone.trim() : null);
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(userInsert.lastInsertRowid);
  } else if (name.trim()) {
    db.prepare('UPDATE users SET name = ?, phone = COALESCE(?, phone) WHERE id = ?')
      .run(name.trim(), phone ? phone.trim() : null, user.id);
  }

  const existingReg = db.prepare(`
    SELECT * FROM registrations WHERE user_id = ? AND event_id = ?
  `).get(user.id, eventId);

  if (existingReg) {
    if (existingReg.status === 'confirmed') {
      return res.status(409).json({ error: 'You are already registered for this event.' });
    }

    db.prepare(`
      UPDATE registrations SET status = 'confirmed', registered_at = CURRENT_TIMESTAMP WHERE id = ?
    `).run(existingReg.id);

    return res.status(200).json({
      message: 'Registration re-confirmed!',
      registrationId: existingReg.id
    });
  }

  const regInsert = db.prepare(`
    INSERT INTO registrations (user_id, event_id, status) VALUES (?, ?, 'confirmed')
  `).run(user.id, eventId);

  res.status(201).json({
    message: 'Successfully registered for the event!',
    registrationId: regInsert.lastInsertRowid
  });
});

app.get('/api/registrations', (req, res) => {
  const { email } = req.query;
  if (!email) {
    return res.status(400).json({ error: 'Email query parameter is required.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const registrations = db.prepare(`
    SELECT 
      r.id AS registration_id,
      r.status,
      r.registered_at,
      u.name AS user_name,
      u.email AS user_email,
      e.id AS event_id,
      e.title AS event_title,
      e.date AS event_date,
      e.location AS event_location
    FROM registrations r
    JOIN users u ON r.user_id = u.id
    JOIN events e ON r.event_id = e.id
    WHERE u.email = ?
    ORDER BY r.registered_at DESC
  `).all(normalizedEmail);

  res.json(registrations);
});

app.patch('/api/registrations/:id/cancel', (req, res) => {
  const { id } = req.params;
  const reg = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);

  if (!reg) {
    return res.status(404).json({ error: 'Registration record not found.' });
  }

  if (reg.status === 'cancelled') {
    return res.status(400).json({ error: 'Registration is already cancelled.' });
  }

  db.prepare(`UPDATE registrations SET status = 'cancelled' WHERE id = ?`).run(id);
  res.json({ message: 'Registration cancelled successfully.' });
});

app.listen(PORT, () => {
  console.log(`Event Registration Server running at http://localhost:${PORT}`);
  console.log(`Organizer Passkey: ${ORGANIZER_SECRET}`);
});