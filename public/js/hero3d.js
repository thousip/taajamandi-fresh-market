// TaajaMandi hero: real-time 3D produce (from the owner's Sage-Cream-Burgundy 3D reference, 28 Nov 2026).
// Decorative only (aria-hidden). Progressive enhancement: loaded after the page is idle, skipped for reduced motion,
// data-saver and devices without WebGL, paused when off-screen or in a background tab. If three.js cannot load,
// the static hero stays as it is. three.js is pinned to an exact version.
const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";

function canRun(host) {
  if (!host) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  if (navigator.connection?.saveData) return false;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { return false; }
}

async function start(host) {
  const THREE = await import(THREE_URL);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  camera.position.set(0, 0, 9);
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  host.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xf4ffe9, 0x31543a, 2.1));
  const key = new THREE.DirectionalLight(0xffffff, 3.2);
  key.position.set(-3, 5, 7); scene.add(key);
  const rim = new THREE.PointLight(0xe8d2b5, 26, 20);
  rim.position.set(4, 1, 4); scene.add(rim);

  const group = new THREE.Group(); scene.add(group);
  const sphere = new THREE.SphereGeometry(1, 48, 36);
  const mat = (color, rough = 0.34) => new THREE.MeshPhysicalMaterial({ color, roughness: rough, metalness: 0, clearcoat: 0.65, clearcoatRoughness: 0.2 });
  function produce(color, pos, scale, rot, kind = "round") {
    const g = new THREE.Group();
    const body = new THREE.Mesh(sphere, mat(color, 0.28));
    body.scale.set(...scale); g.add(body);
    if (kind === "tomato") {
      const leafMat = mat(0x2c8a43, 0.55);
      for (let i = 0; i < 6; i++) {
        const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.42, 5), leafMat);
        leaf.position.set(Math.cos(i * Math.PI / 3) * 0.12, 0.72, Math.sin(i * Math.PI / 3) * 0.12);
        leaf.rotation.z = -0.7; leaf.rotation.x = Math.PI / 2; g.add(leaf);
      }
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.25, 8), mat(0x47743a));
      stem.position.y = 0.91; g.add(stem);
    } else if (kind === "orange") {
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.18, 8), mat(0x55783b));
      stem.position.y = 0.98; g.add(stem);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.18, 16, 12), mat(0x438b48));
      leaf.scale.set(1.8, 0.22, 0.7); leaf.position.set(0.18, 1.02, 0); leaf.rotation.z = 0.35; g.add(leaf);
    } else if (kind === "avocado") {
      const seed = new THREE.Mesh(new THREE.SphereGeometry(0.28, 24, 18), mat(0x86512d, 0.42));
      seed.position.z = 0.86; seed.scale.set(1, 1, 0.48); g.add(seed);
    }
    g.position.set(...pos); g.rotation.set(...rot);
    group.add(g); return g;
  }
  const items = [
    produce(0xe34b38, [-1.45, 0.05, 0.2], [0.94, 0.9, 0.82], [0.2, 0.3, -0.12], "tomato"),
    produce(0xf5a623, [0.55, -0.35, -0.25], [0.92, 0.92, 0.86], [0.1, -0.3, 0.12], "orange"),
    produce(0x6b9a45, [1.65, 0.72, -0.45], [0.67, 1.05, 0.62], [0.1, 0.2, -0.18], "avocado"),
    produce(0xf0d34c, [-0.05, 1.12, -1.0], [0.55, 0.55, 0.5], [0.3, 0.2, 0.2], "round"),
  ];
  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.25, 0.012, 8, 120), new THREE.MeshBasicMaterial({ color: 0xa5a79b, transparent: true, opacity: 0.34 }));
  ring.rotation.x = 1.05; ring.rotation.y = -0.3; group.add(ring);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(2.55, 0.008, 8, 120), new THREE.MeshBasicMaterial({ color: 0xe8d2b5, transparent: true, opacity: 0.32 }));
  ring2.rotation.x = 0.55; ring2.rotation.y = 0.7; group.add(ring2);

  const resize = () => {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(host); resize();
  let px = 0, py = 0;
  host.parentElement?.addEventListener("pointermove", (e) => {
    const r = host.getBoundingClientRect();
    px = ((e.clientX - r.left) / r.width - 0.5) * 0.35;
    py = ((e.clientY - r.top) / r.height - 0.5) * 0.25;
  }, { passive: true });

  let visible = true, frame = 0;
  const clock = new THREE.Clock();
  const tick = () => {
    frame = 0;
    if (!visible || document.hidden) return;
    const t = clock.getElapsedTime();
    group.rotation.y += (px - group.rotation.y) * 0.018;
    group.rotation.x += (-py + Math.sin(t * 0.35) * 0.035 - group.rotation.x) * 0.018;
    group.position.y = Math.sin(t * 0.8) * 0.08;
    items.forEach((o, i) => { o.rotation.y += 0.0025 * (i % 2 ? 1 : -1); o.position.y += Math.sin(t * 1.1 + i * 1.7) * 0.0017; });
    ring.rotation.z = t * 0.12; ring2.rotation.z = -t * 0.09;
    renderer.render(scene, camera);
    frame = requestAnimationFrame(tick);
  };
  const resume = () => { if (!frame && visible && !document.hidden) frame = requestAnimationFrame(tick); };
  new IntersectionObserver((entries) => { visible = entries.some((e) => e.isIntersecting); resume(); }).observe(host);
  document.addEventListener("visibilitychange", resume);
  host.classList.add("tm3d-ready");
  resume();
}

const host = document.getElementById("tm3d-stage");
if (canRun(host)) {
  const go = () => start(host).catch((e) => { console.warn("3D hero unavailable; static hero shown", e?.message || e); host.remove(); });
  if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 2500 }); else setTimeout(go, 600);
} else host?.remove();
