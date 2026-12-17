import initSQLite from './vendor/sqlite/sqlite3.mjs';
import {loadEvidence,strategyEvidence} from './history-evidence.mjs';
import { changeReview, reviewGet, reviewList, reviewCount, initReviewPresets } from './reviews.mjs';
import { backupSuperset, reviewSuperset } from './backup-guard.mjs';
import { queryStats } from './trade-stats.mjs';
import { queryTradeDetail, queryTradeHistory } from './trade-history.mjs';
import { localSyncContext,stagePreview } from './sync-stage.mjs';

import { syncInfo,prepareSync,commitSync } from './sync-commit.mjs';

const recovery='/before-phone-sync.sqlite';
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
  const summary=db.selectObject(`SELECT
    (SELECT MAX(version) FROM schema_migrations) AS version,
    (SELECT COUNT(*) FROM trade_cycles
      WHERE superseded_at_ms IS NULL AND status = 'zero-candidate') AS cycles,
    (SELECT COUNT(*) FROM fills) AS fills,
    (SELECT MIN(filled_at_ms) FROM fills) AS firstFill,
    (SELECT MAX(filled_at_ms) FROM fills) AS lastFill,
    (SELECT COUNT(*) FROM bills) AS bills,
    (SELECT COUNT(*) FROM trade_reviews) AS reviews`);
  return {...summary,reviews:reviewCount(db),strategies:strategyEvidence(db,loadEvidence(db)).items.length};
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

function validateSource(db) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
  const tables = new Set(db.selectValues("SELECT name FROM pragma_table_list WHERE schema='main' AND type='table'"));
  if (!tables.has('schema_migrations')) throw new DatabaseError('请选择兼容的 OKX Trade Manager 数据库。');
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

function persistDatabase(source,targetName=filename) {
  const { capi } = sqlite;
  const target = new pool.OpfsSAHPoolDb(targetName, 'c');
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
    const safe=readStored(current=>backupSuperset(current,source),'r');
    if(safe===false)throw new DatabaseError('备份比本机数据旧、缺少本机记录或账户不一致，未覆盖。请使用最新的完整备份。');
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
self.addEventListener('message', async ({ data: { id, type, file, replace, filters, cycleId, uid, preview, mutation } }) => {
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
        if (type==='restore-sync') {
          if(replace!==true||!pool.getFileNames().includes(recovery))throw new DatabaseError('没有可用的同步恢复点。');
          const backup=new pool.OpfsSAHPoolDb(recovery,'r');
          try{validateSource(backup);if(!readStored(db=>reviewSuperset(db,backup),'r'))throw new DatabaseError('恢复点缺少较新的复盘或标签，未覆盖当前库。');persistDatabase(backup);}
          finally{backup.close();}
          return readStored(getSummary);
        }
        if (['sync-context','stage-preview','sync-commit','sync-last'].includes(type)) {
          if(type==='sync-last')return readStored(db=>({...syncInfo(adapter(db),'0').last,hasRecovery:pool.getFileNames().includes(recovery)}),'r');
          if(typeof uid!=='string'||!/^\d{1,30}$/.test(uid))throw new DatabaseError('账户无法核对。');
          if(!pool.getFileNames().includes(filename))throw new DatabaseError('还未导入手机本地历史库；本次未写入。');
          try {
            if(type==='sync-context')return readStored(db=>syncInfo(adapter(db),uid),'r');
            if(type==='stage-preview'){
              const stage=new sqlite.oo1.DB(':memory:');
              try{return readStored(db=>stagePreview(adapter(db),adapter(stage),{...preview,uid}),'r');}
              finally{stage.close();}
            }
            const plan=readStored(db=>prepareSync(adapter(db),{...preview,uid}),'r');
            if(!plan)throw new DatabaseError('还未导入手机本地历史库。');
            if(plan.needRecovery){
              try{readStored(db=>{persistDatabase(db,recovery);return true;},'r');}
              catch{throw new DatabaseError('无法创建本机同步恢复点，历史库未改。请检查可用空间。');}
            }
            const target=new pool.OpfsSAHPoolDb(filename,'w');
            try{
              target.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
              const report=commitSync(adapter(target),{...preview,uid});
              return {...report,hasRecovery:pool.getFileNames().includes(recovery)};
            }finally{target.close();}
          }catch(e){
            if(e instanceof DatabaseError)throw e;
            const reasons={'account-mismatch':'当前 OKX 账户与历史库不一致；未写入。',
              'identity-insufficient':'订单、成交和账单的共同证据不足；保留只读，未写入历史库。',
              'identity-conflict':'交易记录存在不可变字段冲突；保留只读，未写入历史库。',
              'coverage-incomplete':'接口数据分页不完整；本次未写入，请稍后再试。',
              'conflicting-response':'OKX 返回的记录出现冲突；本次未写入。'};
            throw new DatabaseError(reasons[e.message]??(type==='sync-commit'?'本次同步未提交，原历史库保留。':'无法读取手机本地数据库。'));
          }
        }
        if(type==='review-get'||type==='review-list'){
          if(!pool.getFileNames().includes(filename))return null;
          const target=new pool.OpfsSAHPoolDb(filename,'w');
          try{
            target.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
            initReviewPresets(target);
            return type==='review-get'?reviewGet(target,cycleId):reviewList(target,filters);
          }finally{target.close();}
        }
        if (type==='review-change') {
          if(!pool.getFileNames().includes(filename))throw new DatabaseError('请先导入历史数据库。');
          const target=new pool.OpfsSAHPoolDb(filename,'w');
          try {
            target.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;');
            return changeReview(target,mutation);
          }catch(error){throw new DatabaseError(error.message);}
          finally{target.close();}
        }
        if (type === 'stats') return readStored(db => queryStats(db, filters), 'r');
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
