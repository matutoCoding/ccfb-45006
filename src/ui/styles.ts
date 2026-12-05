/** 全局样式（自注入到 document） */
const css = `
:root {
  --bg: #0e1116;
  --panel: #171c24;
  --panel2: #1f2630;
  --border: #2a3340;
  --text: #e6ebf2;
  --muted: #8b97a7;
  --accent: #4a90d9;
  --accent2: #5fb878;
  --warn: #d98a4a;
  --danger: #d9534f;
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; font-family: system-ui, "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); font-size: 14px; }
#app { display: flex; flex-direction: column; height: 100vh; }
.app-shell { display: flex; flex: 1; min-height: 0; }
.sidebar { width: 188px; background: var(--panel); border-right: 1px solid var(--border); padding: 14px 10px; flex-shrink: 0; overflow-y: auto; }
.sidebar .brand { font-weight: 700; font-size: 15px; padding: 6px 10px 14px; color: var(--accent); }
.nav-item { display: block; padding: 9px 12px; margin: 3px 0; border-radius: 7px; color: var(--muted); text-decoration: none; cursor: pointer; }
.nav-item:hover { background: var(--panel2); color: var(--text); }
.nav-item.active { background: var(--accent); color: #fff; }
.main { flex: 1; min-width: 0; overflow-y: auto; padding: 20px 24px; }
.topbar { height: 50px; display: flex; align-items: center; padding: 0 20px; border-bottom: 1px solid var(--border); background: var(--panel); gap: 14px; }
h1 { font-size: 19px; margin: 0 0 16px; }
h2 { font-size: 15px; margin: 18px 0 10px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 14px; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); font-size: 13px; }
th { color: var(--muted); font-weight: 600; }
tr:hover td { background: var(--panel2); }
button, .btn { background: var(--accent); color: #fff; border: none; padding: 8px 14px; border-radius: 7px; cursor: pointer; font-size: 13px; }
button:hover { filter: brightness(1.1); }
button.secondary { background: var(--panel2); border: 1px solid var(--border); }
button.danger { background: var(--danger); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
input, select, textarea { background: var(--panel2); border: 1px solid var(--border); color: var(--text); padding: 8px 10px; border-radius: 7px; font-size: 13px; }
input:focus, select:focus { outline: none; border-color: var(--accent); }
.form-row { display: flex; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; align-items: center; }
.form-row label { color: var(--muted); min-width: 70px; }
.muted { color: var(--muted); }
.pill { display: inline-block; padding: 2px 9px; border-radius: 20px; font-size: 12px; background: var(--panel2); border: 1px solid var(--border); }
.pill.good { color: var(--accent2); border-color: var(--accent2); }
.pill.warn { color: var(--warn); border-color: var(--warn); }
.pill.danger { color: var(--danger); border-color: var(--danger); }
.grid { display: grid; gap: 14px; }
.grid.cols-3 { grid-template-columns: repeat(3, 1fr); }
.grid.cols-2 { grid-template-columns: repeat(2, 1fr); }
.stat { font-size: 26px; font-weight: 700; color: var(--accent); }
.stat-label { color: var(--muted); font-size: 12px; margin-top: 4px; }
.progress-wrap { height: 8px; background: var(--panel2); border-radius: 6px; overflow: hidden; margin: 10px 0; }
.progress-bar { height: 100%; background: var(--accent); transition: width 0.2s; }
.canvas-wrap { background: #05070a; border-radius: 10px; border: 1px solid var(--border); position: relative; min-height: 420px; display: flex; align-items: center; justify-content: center; }
.canvas-wrap canvas { max-width: 100%; max-height: 70vh; }
.toolbar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.toolbar button.active { background: var(--accent2); }
.toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); background: var(--panel2); border: 1px solid var(--accent); padding: 10px 18px; border-radius: 8px; z-index: 100; }
.legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; color: var(--muted); margin-top: 8px; }
.legend span::before { content: "●"; margin-right: 5px; }
.empty { color: var(--muted); text-align: center; padding: 40px; }
.clickable { cursor: pointer; }
.flex-between { display: flex; justify-content: space-between; align-items: center; }
.tag-hemorrhage { color: #e06666; }
.tag-exudate { color: #e8d060; }
.tag-microaneurysm { color: #d98ad0; }
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);
