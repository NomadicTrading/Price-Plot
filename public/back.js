/* The phone's Back button (and back swipe) closes the window that's open instead of leaving the page, the way Android
   apps work. Each open window adds one step to the browser's history (state.ppov = how many are open); going back takes
   that step off and closes the top window. A window closed with its own button leaves its step behind: it's used again
   by the next window, or skipped on the way back, so Back never seems to do nothing.
   Load this before the page's own scripts: browsers run "popstate" listeners in the order they were added, and this one
   has to see a step back first. Then call ppBack({ sel: the windows, close(window): closes one, extra(): levels open
   inside a window }) once the page is ready. */
let ppBack;
{
  let sel = "", close, extra;
  const back = history.back.bind(history), push = history.pushState.bind(history), swap = history.replaceState.bind(history);
  const depth = () => (history.state && history.state.ppov) || 0;
  const all = () => (sel ? document.querySelectorAll(sel) : []), open = () => all().length + (extra ? extra() : 0);
  let cur = depth(), going = 0, asked = false; // going: a step back is on its way; asked: the page itself asked for it
  const leave = (mine) => { asked = mine; clearTimeout(going); going = setTimeout(() => { going = 0; asked = false; sync(); }, 500); back(); };
  history.back = () => leave(true);
  history.pushState = (...a) => { push(...a); cur = depth(); };
  history.replaceState = (...a) => { swap(...a); cur = depth(); };
  function sync() { if (going) return; const n = open(); while (cur < n) { cur++; push({ ...(history.state || {}), ppov: cur }, ""); } }
  addEventListener("popstate", (e) => {
    const was = cur, mine = asked; cur = depth(); clearTimeout(going); going = 0; asked = false;
    if (was > cur) {
      e.stopImmediatePropagation(); // only a window's step came off: the page underneath stays as it is
      if (mine) return leave(true); // the page meant its own step, which is the next one
      if (open() <= cur) return leave(false); // left behind by a window that's already closed
      const top = [...all()].pop(); if (top) close(top);
    }
    setTimeout(sync, 0);
  }, true);
  window.ppBackSync = sync;
  ppBack = (o) => { ({ sel, close, extra } = o); new MutationObserver(sync).observe(document.body, { childList: true }); sync(); };
}
