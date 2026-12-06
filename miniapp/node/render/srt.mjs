export function srtFromItems(items) {
  const fmt = (sec) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), r = ms % 1000;
    const p = (n, w) => String(n).padStart(w, '0');
    return p(h, 2) + ':' + p(m, 2) + ':' + p(s, 2) + ',' + p(r, 3);
  };
  return items.map((it, i) => (i + 1) + '\n' + fmt(it.startSec) + ' --> ' + fmt(it.endSec) + '\n' + it.text.replace(/\r?\n/g, ' ') + '\n').join('\n');
}
