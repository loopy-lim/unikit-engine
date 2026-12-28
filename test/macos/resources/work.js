export function workload(update) {
  console.log('RESOURCE_READY');
  setTimeout(() => {
    let n = 0;
    const start = Date.now();
    console.log('RESOURCE_START');
    function step() {
      update(++n);
      if (n < 100) setTimeout(step, Math.max(1, start + (n + 1) * 50 - Date.now()));
      else console.log(`RESOURCE_DONE ${n} ${Date.now() - start}`);
    }
    setTimeout(step, 50);
  }, 4200);
}
