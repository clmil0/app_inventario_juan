// Esquema de la BD local (SQLite). Se ejecuta en cada arranque (CREATE ... IF NOT EXISTS),
// así una instalación nueva funciona sin tener que correr init_db.js a mano.

const SCHEMA_SQL = `
-- Perfiles (Usuarios)
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL DEFAULT '123456',
  role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('admin', 'operator')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  is_active INTEGER DEFAULT 1
);

-- Categorías
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Productos
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand TEXT DEFAULT '',
  cost_price REAL DEFAULT 0,
  sale_price REAL DEFAULT 0,
  stock INTEGER DEFAULT 0,
  min_stock INTEGER DEFAULT 5,
  is_favorite INTEGER DEFAULT 0,
  category_id INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  is_active INTEGER DEFAULT 1,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

-- Ventas
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  operator_name TEXT NOT NULL,
  customer_name TEXT DEFAULT 'Cliente Anónimo',
  subtotal_amount REAL DEFAULT 0,
  discount_amount REAL DEFAULT 0,
  total_amount REAL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  payment_method TEXT DEFAULT 'Caja' CHECK (payment_method IN ('Caja', 'Yape/Plin', 'Transferencia', 'POS')),
  status TEXT DEFAULT 'COMPLETADA' CHECK (status IN ('COMPLETADA', 'ANULADA'))
);

-- Items de Venta
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  unit_price REAL NOT NULL,
  quantity INTEGER NOT NULL,
  subtotal REAL NOT NULL,
  unit_cost REAL DEFAULT 0,
  FOREIGN KEY (sale_id) REFERENCES sales(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Reparaciones
CREATE TABLE IF NOT EXISTS repairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  customer_phone TEXT DEFAULT '',
  equipment_type TEXT NOT NULL,
  brand_model TEXT NOT NULL,
  fault_description TEXT NOT NULL,
  operator_name TEXT NOT NULL,
  total_amount REAL DEFAULT 0,
  advance_payment REAL DEFAULT 0,
  remaining_balance REAL DEFAULT 0,
  status TEXT DEFAULT 'PENDIENTE' CHECK (status IN ('PENDIENTE', 'EN_DIAGNOSTICO', 'EN_PROCESO', 'TERMINADO', 'ENTREGADO')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  internal_parts_cost REAL DEFAULT 0,
  internal_external_cost REAL DEFAULT 0,
  net_profit REAL DEFAULT 0,
  advance_payment_method TEXT DEFAULT 'Caja' CHECK (advance_payment_method IN ('Caja', 'Yape/Plin', 'Transferencia', 'POS')),
  final_payment_method TEXT DEFAULT 'Caja' CHECK (final_payment_method IN ('Caja', 'Yape/Plin', 'Transferencia', 'POS')),
  warranty_days INTEGER DEFAULT 30,
  delivered_at DATETIME,
  equipments TEXT DEFAULT '[]',
  group_ticket TEXT
);

-- Historial de Estado de Reparaciones
CREATE TABLE IF NOT EXISTS repair_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id INTEGER,
  status TEXT NOT NULL,
  notes TEXT DEFAULT '',
  changed_by TEXT NOT NULL,
  changed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (repair_id) REFERENCES repairs(id)
);

-- Auditoría de Stock
CREATE TABLE IF NOT EXISTS stock_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  quantity_change INTEGER NOT NULL,
  previous_stock INTEGER NOT NULL,
  new_stock INTEGER NOT NULL,
  operator_name TEXT NOT NULL,
  notes TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  movement_type TEXT DEFAULT 'INGRESO_PROVEEDOR' CHECK (movement_type IN ('VENTA', 'USO_EN_REPARACION', 'INGRESO_PROVEEDOR', 'AJUSTE_MERMA', 'DEVOLUCION_CLIENTE')),
  reference_id INTEGER,
  reference_code TEXT,
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Historial de Precios
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  old_cost_price REAL,
  new_cost_price REAL,
  old_sale_price REAL,
  new_sale_price REAL,
  changed_by TEXT NOT NULL,
  notes TEXT DEFAULT '',
  changed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Configuración: Tipos de Equipo
CREATE TABLE IF NOT EXISTS equipment_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

-- Configuración: Marcas/Modelos
CREATE TABLE IF NOT EXISTS brand_models (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);

-- Configuración: Marcas que corresponden a cada Tipo de Equipo (una marca puede estar en varios tipos)
CREATE TABLE IF NOT EXISTS equipment_type_brands (
  equipment_type_id INTEGER NOT NULL,
  brand_model_id INTEGER NOT NULL,
  PRIMARY KEY (equipment_type_id, brand_model_id),
  FOREIGN KEY (equipment_type_id) REFERENCES equipment_types(id),
  FOREIGN KEY (brand_model_id) REFERENCES brand_models(id)
);

-- Repuestos usados en reparación
CREATE TABLE IF NOT EXISTS repair_parts_used (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id INTEGER,
  product_id INTEGER,
  product_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost REAL NOT NULL DEFAULT 0,
  total_cost REAL NOT NULL DEFAULT 0,
  added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (repair_id) REFERENCES repairs(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Costos externos de reparación
CREATE TABLE IF NOT EXISTS repair_external_costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repair_id INTEGER,
  concept TEXT NOT NULL,
  cost_amount REAL NOT NULL CHECK (cost_amount >= 0),
  payment_method TEXT DEFAULT 'Caja' CHECK (payment_method IN ('Caja', 'Yape/Plin', 'Transferencia', 'POS')),
  provider_name TEXT DEFAULT '',
  recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (repair_id) REFERENCES repairs(id)
);

-- Fallas Comunes
CREATE TABLE IF NOT EXISTS common_faults (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  equipment_type_id INTEGER,
  FOREIGN KEY (equipment_type_id) REFERENCES equipment_types(id)
);

-- Imágenes de Reparación
CREATE TABLE IF NOT EXISTS repair_images (
  id TEXT PRIMARY KEY,
  repair_id INTEGER,
  image_url TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (repair_id) REFERENCES repairs(id)
);

-- Fotos y videos (productos y reparaciones). El archivo vive en la carpeta "media" junto a la BD
-- (nada se sube a la nube); url solo se usa para fotos antiguas que se habían subido a Cloudinary.
CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('product', 'repair')),
  owner_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video')),
  file_name TEXT,
  url TEXT,
  mime TEXT DEFAULT '',
  size INTEGER DEFAULT 0,
  duration REAL,
  position INTEGER DEFAULT 0,
  created_by TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_media_owner ON media_files (owner_type, owner_id, position);

-- Lotes de Inventario
CREATE TABLE IF NOT EXISTS inventory_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  original_quantity INTEGER NOT NULL,
  remaining_quantity INTEGER NOT NULL,
  cost_price REAL NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Revalorizaciones de Inventario
CREATE TABLE IF NOT EXISTS inventory_revaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  product_name TEXT,
  old_cost_price REAL,
  new_cost_price REAL,
  stock_at_change INTEGER,
  revaluation_profit REAL,
  changed_by TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (product_id) REFERENCES products(id)
);

-- Retiros de dinero (caja). Nunca se borran: un retiro equivocado se ANULA y queda el registro.
-- La ganancia generada no cambia al retirar; solo baja lo "disponible para retirar".
CREATE TABLE IF NOT EXISTS cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_type TEXT NOT NULL DEFAULT 'RETIRO' CHECK (movement_type IN ('RETIRO')),
  amount REAL NOT NULL CHECK (amount > 0),
  source TEXT NOT NULL DEFAULT 'Caja' CHECK (source IN ('Caja', 'Yape/Plin', 'Transferencia', 'POS')),
  reason TEXT NOT NULL DEFAULT 'Retiro personal',
  notes TEXT DEFAULT '',
  operator_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVO' CHECK (status IN ('ACTIVO', 'ANULADO')),
  void_reason TEXT DEFAULT '',
  voided_by TEXT,
  voided_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Fondo inicial de la caja: con cuánto efectivo abrió el cajón cada día. Una fila por día;
-- si no hay fila, todavía no se preguntó (el cuadre usa 0 y sigue pidiendo el dato).
CREATE TABLE IF NOT EXISTS cash_openings (
  business_date TEXT PRIMARY KEY,
  amount REAL NOT NULL DEFAULT 0 CHECK (amount >= 0),
  operator_name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Cierre de caja del día: lo que se contó en cada medio de pago frente a lo que debía haber.
-- Una fila por día. Mientras está PENDIENTE quien cerró puede corregirlo; el administrador lo VALIDA.
-- expected_json / counted_json: { "Caja": 0, "Yape/Plin": 0, "Transferencia": 0, "POS": 0 }
CREATE TABLE IF NOT EXISTS cash_closings (
  business_date TEXT PRIMARY KEY,
  closer_name TEXT NOT NULL,
  expected_json TEXT NOT NULL DEFAULT '{}',
  counted_json TEXT NOT NULL DEFAULT '{}',
  total_expected REAL NOT NULL DEFAULT 0,
  total_counted REAL NOT NULL DEFAULT 0,
  difference REAL NOT NULL DEFAULT 0,
  fondo_next REAL NOT NULL DEFAULT 0 CHECK (fondo_next >= 0),
  hand_over REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDIENTE' CHECK (status IN ('PENDIENTE', 'VALIDADO')),
  validated_by TEXT,
  validated_at TEXT,
  closed_at TEXT NOT NULL
);

-- Atajos de reparación express (título y precio), configurables desde Administración
CREATE TABLE IF NOT EXISTS express_shortcuts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
  position INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- Datos iniciales obligatorios
INSERT OR IGNORE INTO profiles (id, username, password, role) VALUES ('admin-uuid-1', 'juan', 'juan123', 'admin');
INSERT OR IGNORE INTO profiles (id, username, password, role) VALUES ('operator-uuid-2', 'junior', 'junior123', 'operator');
`;

// Columnas de fecha por tabla. SQLite guarda CURRENT_TIMESTAMP como 'YYYY-MM-DD HH:MM:SS' (UTC, sin zona),
// y el navegador lo interpreta como hora LOCAL (desfase de 5h en Perú). Se normalizan a ISO-8601 con 'Z'.
const TIMESTAMP_COLUMNS = {
  profiles: ['created_at'],
  categories: ['created_at'],
  products: ['created_at'],
  sales: ['created_at'],
  repairs: ['created_at', 'delivered_at'],
  repair_status_history: ['changed_at'],
  stock_audit: ['created_at'],
  price_history: ['changed_at'],
  repair_parts_used: ['added_at'],
  repair_external_costs: ['recorded_at'],
  repair_images: ['created_at'],
  inventory_batches: ['created_at'],
  inventory_revaluations: ['created_at'],
  cash_movements: ['created_at'],
  media_files: ['created_at'],
  express_shortcuts: ['created_at']
};

const ISO_EXPR = (col) => `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${col}), ${col})`;

function normalizeTimestamps(db) {
  const run = db.transaction(() => {
    for (const [table, cols] of Object.entries(TIMESTAMP_COLUMNS)) {
      for (const col of cols) {
        db.prepare(`UPDATE ${table} SET ${col} = ${ISO_EXPR(col)} WHERE ${col} IS NOT NULL AND ${col} NOT GLOB '*Z'`).run();
      }
    }
  });
  run();
}

// Fotos antiguas de reparaciones (Cloudinary, tabla repair_images) pasan a la galería unificada.
// Se mueven (no se copian) para que una foto borrada desde la galería no reaparezca.
function migrateLegacyImages(db) {
  db.transaction(() => {
    db.exec(`
      INSERT OR IGNORE INTO media_files (id, owner_type, owner_id, kind, url, mime, position, created_at)
      SELECT 'legacy-' || ri.id, 'repair', ri.repair_id, 'image', ri.image_url, 'image/jpeg',
             (SELECT COUNT(*) FROM repair_images r2 WHERE r2.repair_id = ri.repair_id AND r2.created_at < ri.created_at),
             ri.created_at
      FROM repair_images ri WHERE ri.repair_id IS NOT NULL AND ri.image_url IS NOT NULL;
      DELETE FROM repair_images WHERE 'legacy-' || id IN (SELECT id FROM media_files);
    `);
  })();
}

// Columnas agregadas después de la primera versión (CREATE TABLE IF NOT EXISTS no las añade a una BD existente)
const ADDED_COLUMNS = [
  ['repairs', 'is_express', 'INTEGER DEFAULT 0'],
  // Insumos que se descuentan del inventario al cobrar el atajo: [{ "product_id": 1, "quantity": 1 }]
  ['express_shortcuts', 'supplies', "TEXT DEFAULT '[]'"]
];

function migrate(db) {
  db.exec(SCHEMA_SQL);
  for (const [table, col, def] of ADDED_COLUMNS) {
    const exists = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
    if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }

  // Triggers que convierten al vuelo los valores por defecto (CURRENT_TIMESTAMP) a ISO con 'Z'
  for (const [table, cols] of Object.entries(TIMESTAMP_COLUMNS)) {
    for (const col of cols) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS trg_${table}_${col}_iso
        AFTER INSERT ON ${table}
        FOR EACH ROW WHEN NEW.${col} IS NOT NULL AND NEW.${col} NOT GLOB '*Z'
        BEGIN
          UPDATE ${table} SET ${col} = ${ISO_EXPR('NEW.' + col)} WHERE rowid = NEW.rowid;
        END;
      `);
    }
  }

  migrateLegacyImages(db);
  normalizeTimestamps(db);
}

module.exports = { SCHEMA_SQL, TIMESTAMP_COLUMNS, migrate, normalizeTimestamps, migrateLegacyImages };
