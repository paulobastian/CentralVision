// Applied before React renders to avoid a flash of the wrong theme.
try {
  const stored = localStorage.getItem("cv.theme");
  const dark = stored ? stored === "dark" : !window.matchMedia("(prefers-color-scheme: light)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch {
  document.documentElement.classList.add("dark");
}
