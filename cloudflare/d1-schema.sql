-- ==============================================================================
-- Cloudflare D1 Authoritative SQLite Schema for Freelance Flow
-- Total: 22 Tables (3 Auth/System, 16 Business Tables, 3 Auxiliary)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Authentication & System Infrastructure Tables
-- ------------------------------------------------------------------------------

-- Users table (replaces Supabase auth.users & public.user_profiles)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, -- Preserved Supabase UUID
  email TEXT UNIQUE NOT NULL COLLATE NOCASE,
  password_hash TEXT, -- bcrypt hash (cost 12), NULL for legacy users awaiting bridge/admin reset
  display_name TEXT,
  avatar_url TEXT,
  disabled INTEGER DEFAULT 0, -- 0 = active, 1 = disabled
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Sessions table (replaces stateless JWTs with revocable opaque 256-bit sessions)
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY, -- SHA-256(token + SESSION_SECRET)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL, -- ISO8601 string
  created_at TEXT DEFAULT (datetime('now')),
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- Rate limits table (persistent rate limiting across serverless cold starts)
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY, -- e.g. auth:ip:<ip>, auth:email:<email>, share:ip:<ip>
  count INTEGER DEFAULT 1,
  window_start TEXT NOT NULL,
  locked_until TEXT
);

-- ------------------------------------------------------------------------------
-- 2. Business Tables with Composite Primary Key (user_id, id)
-- Sensitive columns encrypted with AES-256-GCM format 'v2:iv:ct'
-- ------------------------------------------------------------------------------

-- Clients table (Encrypted: name, email, phone, address, company, notes)
CREATE TABLE IF NOT EXISTS clients (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  address TEXT,
  company TEXT,
  notes TEXT,
  client_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_clients_id ON clients(id);

-- Projects table (Encrypted: name, description)
CREATE TABLE IF NOT EXISTS projects (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  client_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT DEFAULT 'active',
  start_date TEXT,
  end_date TEXT,
  deadline TEXT,
  budget REAL,
  task_ids TEXT, -- JSON Array of task IDs
  project_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_projects_id ON projects(id);
CREATE INDEX IF NOT EXISTS idx_projects_client_id ON projects(client_id);

-- Tasks table (Encrypted: name, description)
CREATE TABLE IF NOT EXISTS tasks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  project_id TEXT,
  client_id TEXT,
  category_id TEXT,
  quote_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT DEFAULT 'todo',
  priority TEXT DEFAULT 'medium',
  start_date TEXT,
  deadline TEXT,
  estimated_hours REAL DEFAULT 0,
  actual_hours REAL DEFAULT 0,
  eisenhower_quadrant TEXT,
  tags TEXT, -- JSON Array of tag strings
  vector TEXT, -- JSON Array of embedding floats
  deleted_at TEXT,
  task_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tasks_id ON tasks(id);
CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_client_id ON tasks(client_id);
CREATE INDEX IF NOT EXISTS idx_tasks_category_id ON tasks(category_id);
CREATE INDEX IF NOT EXISTS idx_tasks_quote_id ON tasks(quote_id);

-- Quotes table (Encrypted: title, description)
CREATE TABLE IF NOT EXISTS quotes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  client_id TEXT,
  project_id TEXT,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT DEFAULT 'draft',
  total_amount REAL DEFAULT 0,
  currency TEXT DEFAULT 'VND',
  valid_until TEXT,
  terms TEXT,
  notes TEXT,
  quote_data TEXT, -- JSONB (sections, items, payments, formulas)
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_quotes_id ON quotes(id);
CREATE INDEX IF NOT EXISTS idx_quotes_client_id ON quotes(client_id);
CREATE INDEX IF NOT EXISTS idx_quotes_project_id ON quotes(project_id);

-- Quote Items table
CREATE TABLE IF NOT EXISTS quote_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  quote_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  quantity REAL DEFAULT 1,
  unit_price REAL DEFAULT 0,
  total_price REAL DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_quote_items_id ON quote_items(id);
CREATE INDEX IF NOT EXISTS idx_quote_items_quote_id ON quote_items(quote_id);

-- Work Sessions table (time tracking)
CREATE TABLE IF NOT EXISTS work_sessions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  task_id TEXT,
  project_id TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT,
  duration_minutes INTEGER DEFAULT 0,
  description TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_work_sessions_id ON work_sessions(id);
CREATE INDEX IF NOT EXISTS idx_work_sessions_task_id ON work_sessions(task_id);
CREATE INDEX IF NOT EXISTS idx_work_sessions_project_id ON work_sessions(project_id);

-- Collaborators table (Encrypted: name, email, phone, notes)
CREATE TABLE IF NOT EXISTS collaborators (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  role TEXT,
  rate REAL,
  notes TEXT,
  collaborator_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_collaborators_id ON collaborators(id);

-- Collaborator Quotes table
CREATE TABLE IF NOT EXISTS collaborator_quotes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  collaborator_id TEXT,
  task_id TEXT,
  status TEXT DEFAULT 'draft',
  total_amount REAL DEFAULT 0,
  quote_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_collaborator_quotes_id ON collaborator_quotes(id);
CREATE INDEX IF NOT EXISTS idx_collaborator_quotes_collaborator_id ON collaborator_quotes(collaborator_id);
CREATE INDEX IF NOT EXISTS idx_collaborator_quotes_task_id ON collaborator_quotes(task_id);

-- Categories table
CREATE TABLE IF NOT EXISTS categories (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT,
  icon TEXT,
  category_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_categories_id ON categories(id);

-- Quote Templates table
CREATE TABLE IF NOT EXISTS quote_templates (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  template_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_quote_templates_id ON quote_templates(id);

-- Notes table (Encrypted: title, content)
CREATE TABLE IF NOT EXISTS notes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT,
  content TEXT,
  color TEXT,
  position TEXT, -- JSON object: {"x": 100, "y": 200}
  note_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_notes_id ON notes(id);

-- Events table (Encrypted: name, notes)
CREATE TABLE IF NOT EXISTS events (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  task_ids TEXT, -- JSON Array of task IDs
  color TEXT,
  icon TEXT,
  notes TEXT,
  event_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_events_id ON events(id);

-- Fixed Costs table (Encrypted: name)
CREATE TABLE IF NOT EXISTS fixed_costs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  amount REAL DEFAULT 0,
  frequency TEXT DEFAULT 'monthly',
  category TEXT,
  is_active INTEGER DEFAULT 1, -- 1 = true, 0 = false
  cost_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_fixed_costs_id ON fixed_costs(id);

-- Expenses table (Encrypted: name, notes)
CREATE TABLE IF NOT EXISTS expenses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  amount REAL DEFAULT 0,
  date TEXT,
  category TEXT,
  project_id TEXT,
  task_id TEXT,
  notes TEXT,
  expense_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_expenses_id ON expenses(id);
CREATE INDEX IF NOT EXISTS idx_expenses_project_id ON expenses(project_id);
CREATE INDEX IF NOT EXISTS idx_expenses_task_id ON expenses(task_id);

-- AI Analyses table
CREATE TABLE IF NOT EXISTS ai_analyses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  timestamp TEXT,
  analysis TEXT,
  type TEXT,
  result TEXT, -- JSONB
  analysis_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_ai_analyses_id ON ai_analyses(id);

-- AI Productivity Analyses table
CREATE TABLE IF NOT EXISTS ai_productivity_analyses (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  type TEXT,
  result TEXT, -- JSONB
  analysis_data TEXT, -- JSONB
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_ai_productivity_analyses_id ON ai_productivity_analyses(id);

-- ------------------------------------------------------------------------------
-- 3. Auxiliary & Special Purpose Tables
-- ------------------------------------------------------------------------------

-- User Settings table (user_id as Primary Key)
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  language TEXT DEFAULT 'en',
  theme TEXT DEFAULT 'light',
  timezone TEXT DEFAULT 'UTC',
  currency TEXT DEFAULT 'VND',
  google_api_key TEXT,
  google_model TEXT DEFAULT 'gemini-2.5-flash',
  settings_json TEXT DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- AI Usage Logs table (quota tracking for Gemini proxy)
CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  tokens_in INTEGER DEFAULT 0,
  tokens_out INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_user_date ON ai_usage_logs(user_id, created_at);

-- Shares table (replaces Supabase storage bucket)
CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY, -- 122-bit entropy crypto.randomUUID()
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT,
  title TEXT,
  kind TEXT NOT NULL, -- 'quote' | 'timeline' | 'combined'
  data TEXT NOT NULL, -- JSON share blob (<= 1MB)
  view_count INTEGER DEFAULT 0,
  expires_at TEXT, -- ISO8601 string, lazy cleanup on read if expired
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shares_user_id ON shares(user_id);
CREATE INDEX IF NOT EXISTS idx_shares_user_task ON shares(user_id, task_id);
CREATE INDEX IF NOT EXISTS idx_shares_expires_at ON shares(expires_at);
