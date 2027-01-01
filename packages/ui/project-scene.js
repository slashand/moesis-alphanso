// Moesis 3D project scene. Draws host-supplied map facts as glass districts with arced links. It owns no data and
// performs no effects: selection, drill-down and edge inspection are reported to the workspace script through handlers.
import * as THREE from './vendor/three.module.js';

const palettes = {
  app: [0x22d3ee, 0x2dd4bf, 0x38bdf8, 0x5eead4],
  package: [0xa78bfa, 0x818cf8, 0xe879f9, 0xc084fc, 0x6366f1],
  integration: [0xf472b6, 0xfb7185, 0xf0abfc],
  other: [0x60a5fa, 0x93c5fd, 0x7dd3fc]
};
const impactColor = 0xfbbf24;

function family(id) {
  if (/^apps(\/|$)/.test(id))
    return 'app';
  if (/^(packages|libs|modules|crates|services)(\/|$)/.test(id))
    return 'package';
  if (/^integrations(\/|$)/.test(id))
    return 'integration';
  return 'other';
}

function hash(text) {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++)
    value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  return value >>> 0;
}

function hue(node) {
  if (node.impact)
    return impactColor;
  const palette = palettes[family(node.id)];
  return palette[hash(node.id) % palette.length];
}

// Deterministic force layout on the ground plane. Connected districts pull together, every pair repels, and a final
// pass separates footprints so no two districts intersect.
function arrange(nodes, edges) {
  const places = nodes.map((node, position) => {
    const angle = position / Math.max(1, nodes.length) * Math.PI * 2;
    const ring = 3 + nodes.length * .32;
    return { node, x: Math.cos(angle) * ring, z: Math.sin(angle) * ring, dx: 0, dz: 0, radius: node.radius };
  });
  const byId = new Map(places.map(place => [place.node.id, place]));
  const links = edges.map(edge => ({ source: byId.get(edge.source), target: byId.get(edge.target), weight: Math.log2(edge.count + 1) }))
    .filter(link => link.source && link.target);
  const ideal = 6.5;
  for (let iteration = 0; iteration < 420; iteration++) {
    const cooling = 1 - iteration / 420;
    for (const place of places) {
      place.dx = -place.x * .075;
      place.dz = -place.z * .075;
    }
    for (let left = 0; left < places.length; left++) {
      for (let right = left + 1; right < places.length; right++) {
        const a = places[left];
        const b = places[right];
        const dx = a.x - b.x;
        const dz = a.z - b.z;
        const distance = Math.max(.05, Math.hypot(dx, dz));
        const force = ideal * ideal / distance / distance * .5;
        a.dx += dx / distance * force;
        a.dz += dz / distance * force;
        b.dx -= dx / distance * force;
        b.dz -= dz / distance * force;
      }
    }
    for (const link of links) {
      const dx = link.target.x - link.source.x;
      const dz = link.target.z - link.source.z;
      const distance = Math.max(.05, Math.hypot(dx, dz));
      const force = (distance - ideal) / distance * .045 * link.weight;
      link.source.dx += dx * force;
      link.source.dz += dz * force;
      link.target.dx -= dx * force;
      link.target.dz -= dz * force;
    }
    for (const place of places) {
      const length = Math.max(.001, Math.hypot(place.dx, place.dz));
      const step = Math.min(.9 * cooling + .05, length);
      place.x += place.dx / length * step;
      place.z += place.dz / length * step;
    }
  }
  for (let pass = 0; pass < 80; pass++) {
    let moved = false;
    for (let left = 0; left < places.length; left++) {
      for (let right = left + 1; right < places.length; right++) {
        const a = places[left];
        const b = places[right];
        const dx = a.x - b.x || .01;
        const dz = a.z - b.z || .01;
        const distance = Math.hypot(dx, dz);
        const overlap = a.radius + b.radius + 2.2 - distance;
        if (overlap > 0) {
          moved = true;
          a.x += dx / distance * overlap / 2;
          a.z += dz / distance * overlap / 2;
          b.x -= dx / distance * overlap / 2;
          b.z -= dz / distance * overlap / 2;
        }
      }
    }
    if (!moved)
      break;
  }
  return byId;
}

function createScene() {
  const root = document.createElement('div');
  root.className = 'scene';
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Three-dimensional project map. Drag to orbit, scroll to zoom, arrow keys to rotate. Each district is also a labelled button.');
  const labels = document.createElement('div');
  labels.className = 'scene-labels';
  root.append(canvas, labels);
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setClearColor(0, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, .1, 400);
  const world = new THREE.Group();
  scene.add(world);
  const hemisphere = new THREE.HemisphereLight(0xcfe8ff, 0x0b1626, 1.5);
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-10, 18, 12);
  scene.add(hemisphere, key);
  const raycaster = new THREE.Raycaster();
  const orbit = { target: new THREE.Vector3(), azimuth: .7, polar: .95, distance: 30 };
  let handlers = {};
  let graphKey = '';
  let districts = new Map();
  let links = [];
  let pulses = [];
  /** Where the agents of this project are, and the lines that show how they came there. */
  let marks = [];
  let trails;
  let hovered;
  let selected;
  let extent = 10;
  let frame = 0;
  let animating = false;
  let reducedMotion = false;

  function placeCamera() {
    orbit.polar = Math.min(1.42, Math.max(.2, orbit.polar));
    orbit.distance = Math.min(extent * 9, Math.max(4, orbit.distance));
    const flat = Math.sin(orbit.polar) * orbit.distance;
    camera.position.set(orbit.target.x + Math.sin(orbit.azimuth) * flat, Math.cos(orbit.polar) * orbit.distance, orbit.target.z + Math.cos(orbit.azimuth) * flat);
    camera.lookAt(orbit.target);
  }

  function resize() {
    const width = Math.max(2, root.clientWidth);
    const height = Math.max(2, root.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }

  function emphasis() {
    const focus = hovered ?? selected;
    const near = new Set(focus ? [focus] : []);
    for (const link of links) {
      const touches = focus && (link.edge.source === focus || link.edge.target === focus);
      if (touches) {
        near.add(link.edge.source);
        near.add(link.edge.target);
      }
      link.material.opacity = focus ? (touches ? 1 : .07) : link.base;
      link.head.material.opacity = link.material.opacity;
    }
    for (const [id, district] of districts) {
      district.label.classList.toggle('dim', Boolean(focus) && !near.has(id));
      district.label.classList.toggle('selected', id === selected);
      district.label.classList.toggle('hover', id === hovered);
      district.glass.material.opacity = id === focus ? .22 : district.glassBase;
    }
  }

  function draw() {
    frame = 0;
    placeCamera();
    renderer.render(scene, camera);
    const width = root.clientWidth;
    const height = root.clientHeight;
    const point = new THREE.Vector3();
    for (const district of districts.values()) {
      point.copy(district.anchor).project(camera);
      const visible = point.z < 1 && point.z > -1;
      district.label.hidden = !visible;
      if (visible) {
        district.label.style.transform = `translate(-50%, -100%) translate(${((point.x + 1) / 2 * width).toFixed(1)}px, ${((1 - point.y) / 2 * height).toFixed(1)}px)`;
        district.label.style.zIndex = String(Math.round((1 - point.z) * 100000));
      }
    }
    if (animating && pulses.length && !reducedMotion && !document.hidden) {
      const time = performance.now() / 2400;
      for (const pulse of pulses)
        pulse.mesh.position.copy(pulse.curve.getPoint((time + pulse.offset) % 1));
      request();
    }
  }

  function request() {
    if (!frame)
      frame = requestAnimationFrame(draw);
  }

  function fit() {
    orbit.target.set(0, 0, 0);
    const vertical = THREE.MathUtils.degToRad(camera.fov) / 2;
    const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
    orbit.distance = (extent + 1.5) / Math.tan(Math.min(vertical, horizontal)) * .9;
    orbit.azimuth = .6;
    orbit.polar = .78;
    request();
  }

  function clear() {
    world.traverse(object => {
      object.geometry?.dispose();
      if (object.material)
        (Array.isArray(object.material) ? object.material : [object.material]).forEach(material => material.dispose());
    });
    world.clear();
    labels.replaceChildren();
    labels.classList.remove('compact');
    districts = new Map();
    links = [];
    pulses = [];
    trails = undefined;
  }

  function box(width, height, depth, material, x, y, z, parent) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  function buildDistrict(node, place, light) {
    const color = hue(node);
    const group = new THREE.Group();
    group.position.set(place.x, 0, place.z);
    world.add(group);
    const radius = node.radius;
    const layers = node.layers;
    const height = layers * .34 + .5;
    const glow = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.75, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: light ? .10 : .16, depthWrite: false }));
    glow.rotation.x = -Math.PI / 2;
    glow.position.y = .01;
    group.add(glow);
    const base = box(radius * 2, .16, radius * 2, new THREE.MeshStandardMaterial({ color: light ? 0xdfe9f5 : 0x10233a, roughness: .5, metalness: .3, transparent: true, opacity: .92 }), 0, .08, 0, group);
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(base.geometry), new THREE.LineBasicMaterial({ color, transparent: true, opacity: .9 })).translateY(.08));
    const glassBase = node.external ? .03 : .09;
    const glass = box(radius * 1.72, height, radius * 1.72, new THREE.MeshStandardMaterial({ color, transparent: true, opacity: glassBase, roughness: .1, metalness: .1, depthWrite: false, side: THREE.DoubleSide }), 0, .16 + height / 2, 0, group);
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(glass.geometry), new THREE.LineBasicMaterial({ color, transparent: true, opacity: node.external ? .25 : .55 })).translateY(.16 + height / 2));
    const slab = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: node.impact ? .85 : .45, roughness: .35, metalness: .2, transparent: true, opacity: node.external ? .4 : .95 });
    const tower = node.tests ? radius * .78 : radius * .95;
    for (let layer = 0; layer < layers; layer++)
      box(tower, .22, tower, slab, node.tests ? -radius * .25 : 0, .34 + layer * .34, node.tests ? -radius * .2 : 0, group);
    const cube = new THREE.MeshStandardMaterial({ color: 0xe2f1ff, emissive: color, emissiveIntensity: .3, roughness: .4 });
    for (let index = 0; index < node.tests; index++)
      box(.2, .2, .2, cube, radius * .52, .28 + Math.floor(index / 2) * .26, radius * .5 - (index % 2) * .3, group);
    const hit = box(radius * 2, height + .3, radius * 2, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), 0, (height + .3) / 2, 0, group);
    hit.userData.node = node.id;
    const label = document.createElement('button');
    label.type = 'button';
    label.className = `scene-label ${family(node.id)}${node.impact ? ' impact' : ''}${node.live ? ' live' : ''}${node.external ? ' external' : ''}`;
    label.dataset.id = node.id;
    label.setAttribute('aria-label', node.description);
    label.title = `${node.id}\n${node.detail}`;
    const name = document.createElement('strong');
    name.textContent = node.label;
    const detail = document.createElement('span');
    detail.textContent = node.detail;
    label.append(name, detail);
    if (node.state) {
      const badge = document.createElement('i');
      badge.className = `scene-badge ${node.state}`;
      label.append(badge);
    }
    label.addEventListener('click', event => {
      event.stopPropagation();
      handlers.select?.(node.id);
    });
    label.addEventListener('dblclick', event => {
      event.stopPropagation();
      handlers.drill?.(node.id);
    });
    label.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        handlers.drill?.(node.id);
      } else if (event.key === ' ') {
        event.preventDefault();
        handlers.select?.(node.id);
      }
    });
    label.addEventListener('pointerenter', () => hover(node.id));
    label.addEventListener('pointerleave', () => hover(undefined));
    label.addEventListener('focus', () => hover(node.id));
    label.addEventListener('blur', () => hover(undefined));
    labels.append(label);
    districts.set(node.id, { anchor: new THREE.Vector3(place.x, height + .75, place.z), color, glass, glassBase, hit, label, place, top: height });
  }

  /** A line that stays one pixel wide at every distance. A strong link is two of them side by side. */
  function hairlines(curve, pair, material) {
    const points = curve.getPoints(28);
    const beside = curve.getPoint(1).sub(curve.getPoint(0)).cross(new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(.06);
    const lines = new THREE.Group();
    for (const side of pair ? [-1, 1] : [0])
      lines.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points.map(point => point.clone().addScaledVector(beside, side))), material));
    return lines;
  }

  function buildLink(edge, dense) {
    const source = districts.get(edge.source);
    const target = districts.get(edge.target);
    if (!source || !target)
      return;
    const from = new THREE.Vector3(source.place.x, source.top * .55 + .2, source.place.z);
    const to = new THREE.Vector3(target.place.x, target.top * .55 + .2, target.place.z);
    const span = from.distanceTo(to);
    const middle = from.clone().lerp(to, .5);
    middle.y = Math.max(source.top, target.top) + 1.2 + span * .22;
    const curve = new THREE.QuadraticBezierCurve3(from, middle, to);
    const base = edge.impact ? 1 : dense ? .38 : .8;
    const material = new THREE.LineBasicMaterial({ color: edge.impact ? impactColor : source.color, transparent: true, opacity: base, depthWrite: false });
    world.add(hairlines(curve, edge.impact || edge.count > 8, material));
    const head = new THREE.Mesh(new THREE.ConeGeometry(edge.impact ? .12 : .08, .3, 10), new THREE.MeshBasicMaterial({ color: material.color, transparent: true, opacity: base, depthWrite: false }));
    const end = curve.getPoint(.93);
    head.position.copy(end);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(.93).normalize());
    world.add(head);
    const pick = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, .22, 5), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }));
    pick.userData.edge = edge;
    world.add(pick);
    links.push({ base, edge, head, material, pick });
    if (edge.impact) {
      for (let index = 0; index < 2; index++) {
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(.1, 12, 12), new THREE.MeshBasicMaterial({ color: 0xfde68a }));
        mesh.position.copy(curve.getPoint(index / 2 + .2));
        world.add(mesh);
        pulses.push({ curve, mesh, offset: index / 2 });
      }
    }
  }

  function build(data) {
    clear();
    const light = data.light;
    const under = /^#[0-9a-f]{6}/i.test(data.ground ?? '') ? new THREE.Color(data.ground.slice(0, 7)) : undefined;
    hemisphere.intensity = light ? 2.2 : 1.5;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(200, 64), new THREE.MeshBasicMaterial({ color: under ?? (light ? 0xe9f0f8 : 0x060d18), transparent: true, opacity: light ? .55 : .7, depthWrite: false }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -.02;
    world.add(ground);
    const places = arrange(data.nodes, data.edges);
    extent = Math.max(6, ...[...places.values()].map(place => Math.hypot(place.x, place.z) + place.radius));
    const grid = new THREE.GridHelper(Math.ceil(extent * 2.6 / 2) * 2, Math.ceil(extent * 1.3), light ? 0x8fb1d6 : 0x2b5d86, light ? 0xc3d5ea : 0x16304a);
    grid.material.transparent = true;
    grid.material.opacity = .5;
    world.add(grid);
    scene.fog = new THREE.Fog(under ?? (light ? 0xeef3f9 : 0x060d18), extent * 3.5, extent * 9);
    for (const node of data.nodes)
      buildDistrict(node, places.get(node.id), light);
    labels.classList.toggle('compact', data.nodes.length > 14);
    const dense = data.edges.length > 60;
    for (const edge of data.edges)
      buildLink(edge, dense);
    drawMarks();
  }

  /** Puts the agents on their districts. The districts themselves stay as they are. */
  function drawMarks() {
    for (const tag of labels.querySelectorAll('.agent-tag'))
      tag.remove();
    trails?.traverse(object => {
      object.geometry?.dispose();
      object.material?.dispose();
    });
    trails?.removeFromParent();
    trails = new THREE.Group();
    world.add(trails);
    for (const { going, places, shade, words } of marks) {
      const stops = places.filter(id => districts.has(id));
      stops.slice(1).forEach((id, at) => {
        const [from, to] = [stops[at], id].map(name => districts.get(name).anchor);
        const middle = from.clone().add(to).multiplyScalar(.5);
        middle.y += 1.4 + from.distanceTo(to) * .18;
        const curve = new THREE.QuadraticBezierCurve3(from, middle, to);
        trails.add(hairlines(curve, going, new THREE.LineBasicMaterial({ color: shade, opacity: (going ? .95 : .4) * (at + 2) / (stops.length + 1), transparent: true })));
      });
      const here = districts.get(stops.at(-1));
      if (!here)
        continue;
      const tag = document.createElement('i');
      tag.className = `agent-tag${going ? ' going' : ''}`;
      tag.textContent = words;
      tag.style.setProperty('--run', shade);
      here.label.prepend(tag);
    }
    request();
  }

  function hover(id) {
    if (hovered === id)
      return;
    hovered = id;
    emphasis();
    request();
  }

  function pickAt(event) {
    const rect = canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects([...[...districts.values()].map(district => district.hit), ...links.map(link => link.pick)], false);
    return hits[0]?.object.userData;
  }

  let drag;
  canvas.addEventListener('pointerdown', event => {
    drag = { x: event.clientX, y: event.clientY, moved: false, pan: event.button !== 0 || event.shiftKey };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) {
      hover(pickAt(event)?.node);
      canvas.classList.toggle('pointing', Boolean(hovered));
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3)
      drag.moved = true;
    if (drag.pan) {
      const scale = orbit.distance * .0016;
      orbit.target.x -= (Math.cos(orbit.azimuth) * dx + Math.sin(orbit.azimuth) * dy) * scale;
      orbit.target.z -= (-Math.sin(orbit.azimuth) * dx + Math.cos(orbit.azimuth) * dy) * scale;
    } else {
      orbit.azimuth -= dx * .006;
      orbit.polar -= dy * .005;
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    request();
  });
  canvas.addEventListener('pointerup', event => {
    const moved = drag?.moved;
    drag = undefined;
    if (moved)
      return;
    const hit = pickAt(event);
    if (hit?.node)
      handlers.select?.(hit.node);
    else if (hit?.edge)
      handlers.edge?.(hit.edge.edge);
    else
      handlers.select?.(undefined);
  });
  canvas.addEventListener('dblclick', event => {
    const hit = pickAt(event);
    if (hit?.node)
      handlers.drill?.(hit.node);
  });
  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    orbit.distance *= Math.exp(event.deltaY * .0012);
    request();
  }, { passive: false });
  canvas.addEventListener('keydown', event => {
    const step = { ArrowLeft: [-.12, 0, 1], ArrowRight: [.12, 0, 1], ArrowUp: [0, -.08, 1], ArrowDown: [0, .08, 1], '+': [0, 0, .88], '=': [0, 0, .88], '-': [0, 0, 1.14] }[event.key];
    if (!step)
      return;
    event.preventDefault();
    orbit.azimuth += step[0];
    orbit.polar += step[1];
    orbit.distance *= step[2];
    request();
  });
  new ResizeObserver(() => {
    resize();
    request();
  }).observe(root);
  document.addEventListener('visibilitychange', request);

  return {
    root,
    /** Shows the map in `container`. The camera is kept while the same scope stays on screen. */
    show(container, data, next) {
      handlers = next;
      reducedMotion = data.reducedMotion;
      if (root.parentElement !== container)
        container.prepend(root);
      resize();
      const key = JSON.stringify([data.key, [data.light, data.ground], data.nodes.map(node => [node.id, node.impact, node.live, node.state, node.detail]), data.edges.map(edge => [edge.source, edge.target, edge.impact])]);
      const rebuilt = key !== graphKey;
      if (rebuilt) {
        const sameScope = graphKey && JSON.parse(graphKey)[0] === data.key;
        graphKey = key;
        build(data);
        if (!sameScope)
          fit();
      }
      selected = data.selected;
      hovered = undefined;
      animating = true;
      emphasis();
      request();
    },
    fit,
    /** Shows where the agents are. Nothing is built again when they stayed where they were. */
    mark(next) {
      if (JSON.stringify(next) === JSON.stringify(marks))
        return;
      marks = next;
      drawMarks();
    },
    /** Moves the camera to a district and leaves the keyboard where it is. */
    look(id) {
      const district = districts.get(id);
      if (!district || drag)
        return;
      orbit.target.set(district.place.x, 0, district.place.z);
      request();
    },
    /** Centres the camera on one district. */
    focus(id) {
      const district = districts.get(id);
      if (!district)
        return;
      orbit.target.set(district.place.x, 0, district.place.z);
      orbit.distance = Math.min(orbit.distance, extent * 1.6);
      request();
      district.label.focus();
    }
  };
}

let instance;
let failed = false;

window.moesisScene = {
  /** True when WebGL is usable; the workspace falls back to the flat map otherwise. */
  available() {
    if (failed)
      return false;
    try {
      instance ??= createScene();
      return true;
    } catch {
      failed = true;
      return false;
    }
  },
  show: (container, data, handlers) => instance.show(container, data, handlers),
  fit: () => instance?.fit(),
  focus: id => instance?.focus(id),
  look: id => instance?.look(id),
  mark: marks => instance?.mark(marks)
};
window.dispatchEvent(new Event('moesis-scene-ready'));
