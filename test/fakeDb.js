// A small in-memory stand-in for the database, so tests run instantly and need no setup.
// It copies the behaviour our code relies on: filters, sorting, relations, unique values,
// stock arithmetic, and transactions that roll back when something throws.
const { randomUUID } = require('crypto');

const MODELS = {
  user: { unique: [['email']], defaults: () => ({ role: 'CUSTOMER', isBanned: false, createdAt: new Date() }) },
  category: { unique: [['name']], defaults: () => ({}) },
  product: { unique: [], defaults: () => ({ stock: 0, isActive: true, imageUrl: null, categoryId: null, createdAt: new Date() }) },
  order: { unique: [['paymentRef']], defaults: () => ({ status: 'PENDING', paymentRef: null, createdAt: new Date() }) },
  orderItem: { unique: [], defaults: () => ({}) },
  review: { unique: [['userId', 'productId']], defaults: () => ({ comment: null, createdAt: new Date(), updatedAt: new Date() }) },
  address: { unique: [], defaults: () => ({ isDefault: false, createdAt: new Date() }) },
  auditLog: { unique: [], defaults: () => ({ createdAt: new Date(), details: null }) },
};

const RELATIONS = {
  order: { user: { model: 'user', fk: 'userId' }, items: { model: 'orderItem', fk: 'orderId', many: true } },
  orderItem: { product: { model: 'product', fk: 'productId' }, order: { model: 'order', fk: 'orderId' } },
  review: { user: { model: 'user', fk: 'userId' }, product: { model: 'product', fk: 'productId' } },
  product: { category: { model: 'category', fk: 'categoryId' }, reviews: { model: 'review', fk: 'productId', many: true } },
  address: { user: { model: 'user', fk: 'userId' } },
};

// Columns that must point at a real row, like foreign keys in the real database
const FOREIGN_KEYS = {
  product: { categoryId: 'category' },
  order: { userId: 'user' },
  orderItem: { productId: 'product', orderId: 'order' },
  address: { userId: 'user' },
  review: { userId: 'user', productId: 'product' },
};

function dbError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function createFakeDb() {
  let tables = Object.fromEntries(Object.keys(MODELS).map((name) => [name, []]));

  const related = (modelName, rec, relName) => {
    const rel = RELATIONS[modelName]?.[relName];
    if (!rel) return undefined;
    if (rel.many) return tables[rel.model].filter((r) => r[rel.fk] === rec.id);
    return tables[rel.model].find((r) => r.id === rec[rel.fk]) ?? null;
  };

  function matchValue(value, cond) {
    if (cond === null || typeof cond !== 'object' || cond instanceof Date) {
      if (cond instanceof Date && value instanceof Date) return value.getTime() === cond.getTime();
      return value === cond;
    }
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case 'in': return arg.includes(value);
        case 'not': return value !== arg;
        case 'gte': return value >= arg;
        case 'lte': return value <= arg;
        case 'gt': return value > arg;
        case 'lt': return value < arg;
        case 'contains': return String(value ?? '').toLowerCase().includes(String(arg).toLowerCase());
        case 'mode': return true;
        default: throw new Error(`fake db: unsupported filter "${op}"`);
      }
    });
  }

  function matches(modelName, rec, where) {
    if (!where) return true;
    return Object.entries(where).every(([key, cond]) => {
      if (key === 'OR') return cond.some((w) => matches(modelName, rec, w));
      if (key === 'AND') return cond.every((w) => matches(modelName, rec, w));
      if (RELATIONS[modelName]?.[key]) {
        const rel = RELATIONS[modelName][key];
        const rows = related(modelName, rec, key);
        return rel.many ? rows.some((r) => matches(rel.model, r, cond)) : rows ? matches(rel.model, rows, cond) : false;
      }
      return matchValue(rec[key], cond);
    });
  }

  function shape(modelName, rec, args) {
    if (!rec) return null;
    let out = { ...rec };
    if (args?.select) {
      out = {};
      for (const [key, value] of Object.entries(args.select)) {
        if (!value) continue;
        out[key] = RELATIONS[modelName]?.[key] ? shapeRelation(modelName, rec, key, value) : rec[key];
      }
    }
    if (args?.include) {
      for (const [key, value] of Object.entries(args.include)) {
        if (value) out[key] = shapeRelation(modelName, rec, key, value);
      }
    }
    return out;
  }

  function shapeRelation(modelName, rec, key, value) {
    const rel = RELATIONS[modelName][key];
    const sub = value === true ? undefined : value;
    const rows = related(modelName, rec, key);
    return rel.many ? rows.map((r) => shape(rel.model, r, sub)) : shape(rel.model, rows, sub);
  }

  function compare(a, b) {
    if (a === b) return 0;
    if (a === null || a === undefined) return -1;
    if (b === null || b === undefined) return 1;
    return a > b ? 1 : -1;
  }

  function sorted(rows, orderBy) {
    if (!orderBy) return rows;
    const rules = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) => Object.entries(o));
    return [...rows].sort((x, y) => {
      for (const [key, dir] of rules) {
        const c = compare(x[key], y[key]);
        if (c !== 0) return dir === 'desc' ? -c : c;
      }
      return 0;
    });
  }

  function checkRules(modelName, rec, ignoreId) {
    for (const cols of MODELS[modelName].unique) {
      if (cols.some((c) => rec[c] === null || rec[c] === undefined)) continue;
      const clash = tables[modelName].some((r) => r.id !== ignoreId && cols.every((c) => r[c] === rec[c]));
      if (clash) throw dbError('P2002', `Unique constraint failed on ${cols.join(', ')}`);
    }
    for (const [col, target] of Object.entries(FOREIGN_KEYS[modelName] ?? {})) {
      if (rec[col] !== null && rec[col] !== undefined && !tables[target].some((r) => r.id === rec[col])) {
        throw dbError('P2003', `Foreign key constraint failed on ${col}`);
      }
    }
  }

  function applyData(rec, data) {
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && !(value instanceof Date) && ('increment' in value || 'decrement' in value)) {
        rec[key] += (value.increment ?? 0) - (value.decrement ?? 0);
      } else if (value !== undefined) {
        rec[key] = value;
      }
    }
  }

  const make = (modelName) => ({
    async findUnique(args) { return shape(modelName, tables[modelName].find((r) => matches(modelName, r, args.where)), args); },
    async findFirst(args = {}) {
      const rows = sorted(tables[modelName].filter((r) => matches(modelName, r, args.where)), args.orderBy);
      return shape(modelName, rows[0], args);
    },
    async findMany(args = {}) {
      let rows = sorted(tables[modelName].filter((r) => matches(modelName, r, args.where)), args.orderBy);
      if (args.skip) rows = rows.slice(args.skip);
      if (args.take !== undefined) rows = rows.slice(0, args.take);
      return rows.map((r) => shape(modelName, r, args));
    },
    async count(args = {}) { return tables[modelName].filter((r) => matches(modelName, r, args.where)).length; },

    async create(args) {
      const { data } = args;
      const nested = {};
      const rec = { id: randomUUID(), ...MODELS[modelName].defaults() };
      for (const [key, value] of Object.entries(data)) {
        if (RELATIONS[modelName]?.[key]) nested[key] = value;
        else if (value !== undefined) rec[key] = value;
      }
      checkRules(modelName, rec);
      tables[modelName].push(rec);
      for (const [key, value] of Object.entries(nested)) {
        const rel = RELATIONS[modelName][key];
        for (const child of value.create ?? []) await make(rel.model).create({ data: { ...child, [rel.fk]: rec.id } });
      }
      return shape(modelName, rec, args);
    },

    async update(args) {
      const rec = tables[modelName].find((r) => matches(modelName, r, args.where));
      if (!rec) throw dbError('P2025', 'Record to update not found');
      const draft = { ...rec };
      applyData(draft, args.data);
      if (modelName === 'review') draft.updatedAt = new Date();
      checkRules(modelName, draft, rec.id);
      Object.assign(rec, draft);
      return shape(modelName, rec, args);
    },

    async updateMany(args) {
      const rows = tables[modelName].filter((r) => matches(modelName, r, args.where));
      for (const rec of rows) applyData(rec, args.data);
      return { count: rows.length };
    },

    async delete(args) {
      const index = tables[modelName].findIndex((r) => matches(modelName, r, args.where));
      if (index === -1) throw dbError('P2025', 'Record to delete not found');
      const [removed] = tables[modelName].splice(index, 1);
      if (modelName === 'category') tables.product.forEach((p) => { if (p.categoryId === removed.id) p.categoryId = null; });
      if (modelName === 'product') tables.review = tables.review.filter((r) => r.productId !== removed.id);
      return { ...removed };
    },

    async groupBy(args) {
      const rows = tables[modelName].filter((r) => matches(modelName, r, args.where));
      const groups = new Map();
      for (const r of rows) {
        const key = args.by.map((k) => r[k]).join('|');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(r);
      }
      return [...groups.values()].map((list) => {
        const out = {};
        args.by.forEach((k) => { out[k] = list[0][k]; });
        if (args._avg) out._avg = Object.fromEntries(Object.keys(args._avg).map((f) => [f, list.reduce((s, r) => s + r[f], 0) / list.length]));
        if (args._count) out._count = Object.fromEntries(Object.keys(args._count).map((f) => [f, list.length]));
        return out;
      });
    },
  });

  const db = Object.fromEntries(Object.keys(MODELS).map((name) => [name, make(name)]));

  // Like the real thing: if anything inside throws, every change made inside is undone
  db.$transaction = async (fn) => {
    const snapshot = structuredClone(tables);
    try {
      return await fn(db);
    } catch (err) {
      tables = snapshot;
      throw err;
    }
  };

  Object.defineProperty(db, 'tables', { get: () => tables });
  return db;
}

module.exports = { createFakeDb };
