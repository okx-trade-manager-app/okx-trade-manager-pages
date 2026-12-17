import { reviewBusy } from './review-ui.js';
import { databaseBusy } from './database.js';
import { syncBusy } from './okx-settings.js';
const byId=id=>document.getElementById(id);
const offline=byId('offline-status'), check=byId('check-update'), state=byId('update-status');
const banner=byId('pwa-update'), apply=byId('apply-update'), feedback=byId('apply-update-status');
const service=navigator.serviceWorker;
let registration, applying=false, reloaded=false, dismissed, watchedWaiting, failedInstall=false;
function refresh() {
  if (service?.controller) offline.textContent='应用外壳可离线打开';
  const waiting=service?.controller && registration?.waiting;
  banner.hidden=waiting?.state!=='installed' || waiting===dismissed;
  if (waiting && watchedWaiting!==waiting) {
    watchedWaiting=waiting;
    waiting.addEventListener('statechange',refresh);
  }
  if(waiting && !applying) state.textContent='新版已准备好，可以更新。';
}
if (service) {
  service.addEventListener('controllerchange',()=>{
    refresh();
    if(applying && !reloaded) { reloaded=true; location.reload(); }
  });
  service.register('./sw.js',{updateViaCache:'none'}).then(reg=>{
    registration=reg; check.hidden=false;
    const track=()=>{
      const installing=reg.installing;
      if (!installing) return;
      failedInstall=false;
      installing.addEventListener('statechange',()=>{
        if(installing.state==='redundant'&&!reg.waiting && service.controller) {
          failedInstall=true;
          state.textContent='新版未能完整下载，继续使用当前版本。';
        }
        refresh();
      });
    };
    reg.addEventListener('updatefound',track);
    track(); refresh();
  }).catch(()=>{offline.textContent='离线缓存未能启用';});
} else offline.textContent='当前浏览器不支持离线缓存';
byId('dismiss-update').onclick=()=>{ if (!applying) { dismissed=registration?.waiting; refresh(); } };
check.onclick=async()=>{
  if(!registration || applying) return;
  if(registration.waiting) { dismissed=null; refresh(); return; }
  if(!navigator.onLine) { state.textContent='当前离线，已保留当前版本。'; return; }
  check.disabled=true;
  state.textContent='正在检查…'; failedInstall=false;
  try {
    await registration.update();
    if(!registration.waiting && registration.installing) state.textContent='正在后台准备新版…';
    else if(!registration.waiting && !failedInstall) state.textContent='当前已是可用的最新版本。';
    refresh();
  } catch { state.textContent='暂时无法检查更新，已保留当前版本。'; }
  finally { check.disabled=false; }
};
apply.onclick=()=>{
  const waiting=registration?.waiting;
  if(!waiting || applying) return;
  if(databaseBusy()||syncBusy()||reviewBusy()) { feedback.textContent='请等当前数据库操作结束后再更新。'; return; }
  window.dispatchEvent(new Event('okx-before-update'));
  applying=true;
  document.documentElement.dataset.appUpdating='1';
  check.disabled=apply.disabled=true;
  feedback.textContent='正在切换版本…';
  const pipe=new MessageChannel();
  function unable(message) {
    if (reloaded) return;
    applying=false; delete document.documentElement.dataset.appUpdating;
    check.disabled=apply.disabled=false; feedback.textContent=message;
  }
  const timeout=setTimeout(()=>unable('暂未确认切换成功。你可以关闭应用后重开。'),8000);
  pipe.port1.onmessage=({data})=>{
    pipe.port1.close();
    if(data==='activating') return;
    clearTimeout(timeout);
    unable(data==='other-clients'?'请先关闭其他应用窗口，再回来更新。':'暂时无法更新，已保留当前页面。');
  };
  waiting.postMessage({type:'activate-ready-release'},[pipe.port2]);
};
