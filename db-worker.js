import initSQLite from './vendor/sqlite/sqlite3.mjs';
import { queryTradeDetail, queryTradeHistory } from './trade-history.mjs';
import { localSyncContext,stagePreview,checkHistoryProof } from './sync-stage.mjs';

const filename = '/okx-trade-manager.sqlite';
const appPath = new URL('.', self.location.href).pathname;
const directory = '/okx-trade-manager/' + encodeURIComponent(appPath);
const migrations = ['initial', 'fills-bill-id', 'fill-details', 'trade-cycle-persistence'];
const requiredTables = [
  'schema_migrations', 'app_settings', 'instrument_specs', 'orders', 'algo_orders', 'algo_order_links', 'fills', 'bills',
  'trade_cycles', 'trade_cycle_fills', 'funding_allocations', 'trade_reviews', 'tags', 'trade_cycle_tags',
];

// Only the synchronous access handle pool is used, including on cross-origin isolated hosts.
self.sqlite3ApiConfig = { disable: { vfs: { opfs: true, 'opfs-vfs': true, 'opfs-wl': true } } };
let sqlite;
let pool;

class DatabaseError extends Error {}

function getSummary(db) {
  return db.selectObject(`SELECT
    (SELECT MAX(version) FROM schema_migrations) AS version,
    (SELECT COUNT(*) FROM trade_cycles
      WHERE superseded_at_ms IS NULL AND status = 'zero-candidate') AS cycles,
    (SELECT COUNT(*) FROM fills) AS fills,
    (SELECT COUNT(*) FROM bills) AS bills,
    (SELECT COUNT(*) FROM trade_reviews) AS reviews`);
}

function readStored(read, mode = 'w') {
  if (!pool.getFileNames().includes(filename)) return null;
  const db = new pool.OpfsSAHPoolDb(filename, mode);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    // An interrupted first import can leave a destination with no committed schema.
    return db.selectValue('SELECT COUNT(*) FROM sqlite_schema') ? read(db) : null;
  } finally {
    db.close();
  }
}

async function readStoredAsync(read,mode='r') {
  if(!pool.getFileNames().includes(filename))return null;
  const db=new pool.OpfsSAHPoolDb(filename,mode);
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    return db.selectValue('SELECT COUNT(*) FROM sqlite_schema')?await read(db):null;
  }finally{db.close();}
}

function validateSource(db) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
  const tables = new Set(db.selectValues("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'"));
  if (!tables.has('schema_migrations')) throw new DatabaseError('请选择 OKX Trade Manager 的 V4 数据库。');
  const history = db.selectObjects('SELECT version, name FROM schema_migrations ORDER BY version');
  if (history.length !== migrations.length ||
      history.some(({ version, name }, index) => version !== index + 1 || name !== migrations[index])) {
    throw new DatabaseError('请选择迁移版本为 V4 的数据库。');
  }
  if (requiredTables.some(table => !tables.has(table))) {
    throw new DatabaseError('数据库缺少 V4 必需的业务表。');
  }
  const integrity = db.selectValues('PRAGMA integrity_check(1)');
  if (integrity.length !== 1 || integrity[0] !== 'ok') throw new DatabaseError('数据库完整性检查未通过。');
  // Some legacy fills deliberately retain an original order ID whose order export is missing.
  // Allow that soft reference only; hard business links must pass before any replacement.
  const broken=db.selectObjects('PRAGMA foreign_key_check').filter(row=>row.table!=='fills'||row.parent!=='orders');
  if (broken.length) throw new DatabaseError('备份存在损坏的关键关联，未替换当前数据库。');
  getSummary(db);
}

function persistDatabase(source) {
  const { capi } = sqlite;
  const target = new pool.OpfsSAHPoolDb(filename, 'c');
  try {
    target.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
    // SQLite's backup API commits into the single destination transactionally.
    const backup = capi.sqlite3_backup_init(target.pointer, 'main', source.pointer, 'main');
    if (!backup) throw new Error('Unable to initialize SQLite copy');
    let result;
    let finished;
    try {
      result = capi.sqlite3_backup_step(backup, -1);
    } finally {
      finished = capi.sqlite3_backup_finish(backup);
    }
    if (result !== capi.SQLITE_DONE || finished !== capi.SQLITE_OK) {
      throw new Error('SQLite copy did not commit');
    }
  } finally {
    target.close();
  }
}

async function importFile(file, replace) {
  if (readStored(getSummary) && replace !== true) {
    throw new DatabaseError('已有本地数据库。请重新选择文件并确认替换。');
  }
  if (!(file instanceof File) || !/\.(sqlite|db)$/i.test(file.name)) {
    throw new DatabaseError('请选择 .sqlite 或 .db 文件。');
  }

  if (file.size>128*1024*1024) throw new DatabaseError('本版仅支持最大 128 MB 的完整备份。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = new TextEncoder().encode('SQLite format 3\0');
  if (bytes.length < 512 || !signature.every((byte, index) => bytes[index] === byte)) {
    throw new DatabaseError('所选文件不是有效的 SQLite 数据库。');
  }
  if (bytes[18] === 2 || bytes[19] === 2) {
    throw new DatabaseError('请选择已完成 WAL 检查点并切换到单文件日志模式的 SQLite 数据库。');
  }

  const { capi, oo1, wasm } = sqlite;
  const source = new oo1.DB(':memory:');
  let buffer;
  try {
    buffer = wasm.allocFromTypedArray(bytes);
    const size = BigInt(bytes.byteLength);
    const result = capi.sqlite3_deserialize(source.pointer, 'main', buffer, size, size, capi.SQLITE_DESERIALIZE_READONLY);
    if (result !== capi.SQLITE_OK) throw new DatabaseError('所选 SQLite 文件无法读取。');
    try {
      validateSource(source);
    } catch (error) {
      if (error instanceof DatabaseError) throw error;
      throw new DatabaseError('数据库完整性或 V4 业务表检查未通过。');
    }
    persistDatabase(source);
    return readStored(getSummary);
  } finally {
    source.close();
    if (buffer) wasm.dealloc(buffer);
  }
}

function exportStored(){
  const result=readStored(db=>{
    const counts=db.selectObject("SELECT (SELECT COUNT(*) FROM orders) orders,(SELECT COUNT(*) FROM algo_orders) algos,(SELECT COUNT(*) FROM tags) tags");
    const evidence=db.selectValue("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='historical_reconciliation_evidence'")?
      db.selectValue("SELECT COUNT(*) FROM historical_reconciliation_evidence"):0;
    const bytes=sqlite.capi.sqlite3_js_db_export(db.pointer);
    if(!bytes.length)throw new DatabaseError('无法生成完整备份。');
    return {bytes,at:Date.now(),counts:{...getSummary(db),...counts,evidence}};
  }, 'r');
  if(!result)throw new DatabaseError('还未导入数据库。');
  return result;
}
function adapter(db){return {prepare:sql=>({get:(...args)=>db.selectObject(sql,args.length?args:undefined),
  all:(...args)=>db.selectObjects(sql,args.length?args:undefined),run:(...args)=>db.exec(args.length?{sql,bind:args}:sql)}),exec:sql=>db.exec(sql)};}
self.addEventListener('message', async ({ data: { id, type, file, replace, filters, cycleId, uid, preview, proof } }) => {
  try {
    if (type === 'trade-detail' && (typeof cycleId !== 'string' || (!/^BTC-[A-Z]$/.test(cycleId) &&
        (!/^[1-9]\d{0,18}$/.test(cycleId) || BigInt(cycleId) > 9223372036854775807n)))) {
      throw new DatabaseError('交易周期 ID 无效。');
    }
    if (!navigator.locks || !navigator.storage?.getDirectory) {
      throw new DatabaseError('当前浏览器无法使用手机本地存储。请在受信任的 HTTPS 地址使用最新版 Chrome。');
    }
    const summary = await navigator.locks.request(directory, async () => {
      sqlite ??= await initSQLite();
      pool ??= await sqlite.installOpfsSAHPoolVfs({ directory, initialCapacity: 3, verbosity: 0 });
      if (pool.isPaused()) await pool.unpauseVfs();
      try {
        if (type === 'import') return await importFile(file, replace);
        if (type === 'backup') return exportStored();
        if (type === 'sync-context' || type === 'stage-preview') {
          if (typeof uid!=='string'||!/^\d{1,30}$/.test(uid)) throw new DatabaseError('账户无法核对。');
          try {
            const value=await readStoredAsync(async db=>{
              const connection=adapter(db),context=localSyncContext(connection,uid);
              const proofAccount=context.account==='unbound'&&proof?await checkHistoryProof(connection,uid,proof):'unbound';
              if(type==='sync-context')return {...context,account:context.account==='unbound'?proofAccount:context.account};
              const stage=new sqlite.oo1.DB(':memory:');
              try {return stagePreview(connection,adapter(stage),{...preview,uid},proofAccount);}
              finally{stage.close();}
            }, 'r');
            if (!value)throw new DatabaseError('请先导入本机历史库，再生成增量预览。');
            return value;
          }catch(e){
            if(e?.message==='account-mismatch')throw new DatabaseError('当前 OKX 账户与本机历史库不一致；未生成预览。');
            throw e;
          }
        }
        if (type === 'trades') return readStored(db => queryTradeHistory(db, filters), 'r');
        if (type === 'trade-detail') return readStored(db => queryTradeDetail(db, cycleId), 'r');
        return readStored(getSummary);
      } finally {
        pool.pauseVfs();
      }
    });
    self.postMessage({ id, summary },type==='backup'&&summary?.bytes?[summary.bytes.buffer]:[]);
  } catch (error) {
    const message = error instanceof DatabaseError ? error.message :
      type === 'import' ? '导入失败。请检查设备可用空间和所选文件后重试。' : '无法读取手机本地数据库。';
    self.postMessage({ id, error: message });
  }
});
