// The project pictures in space. Every view is built from the same four shapes: blocks, orbs, plates and bridges. They are
// turned and tilted around the middle, drawn from back to front and found again under the pointer. It only draws figures that
// the pictures already have and never reads or changes the project.
window.moesisAtlasSpace = function(scene) {
  'use strict';
  const { active, activity, areaColor, chosenPair, color, context, focused, frame, graph, ground, hair, height, hit, ink, layout, light, list, live, metric, muted, place, text, trace, treemap, view, width } = scene;
  const d3 = window.d3;
  const turn = Math.PI * 2;
  const reach = Math.min(width * .37, height * .49) * (view === 'impact' ? .82 : 1);
  // The eye stands four units before the middle of a picture that is about two units wide.
  const distance = 4;
  const limits = { areas: 60, bridges: 1200, commits: 180, labels: Math.max(6, Math.min(26, Math.round(width * height / 17_000))), pairs: 60, reached: 180 };
  const [cosine, sine] = [Math.cos(scene.angle), Math.sin(scene.angle)];
  const [flat, steep] = [Math.cos(scene.tilt), Math.sin(scene.tilt)];
  const chosenShade = light ? '#b45309' : '#ffc566';
  const shapes = [];
  const labels = [];
  const listed = new Set(list.map(node => node.id));
  const peak = Math.max(1, ...list.map(node => node[metric] || 0));
  const share = node => Math.sqrt((node[metric] || 0) / peak);
  const agentsOf = node => [...new Set(activity.filter(item => item.path === node.path).map(item => item.agent))];
  const marked = node => focused(node.id) || scene.edited.has(node.id);
  const shadeOf = node => marked(node) ? chosenShade : color(node);

  function project([x, y, z]) {
    const across = x * cosine - z * sine;
    const back = x * sine + z * cosine;
    const depth = back * flat + y * steep;
    const scale = reach * distance / (distance - depth);
    return { depth, scale, x: width / 2 + scale * across, y: height * .54 + scale * (back * steep - y * flat) };
  }

  const onCircle = (angle, radius, y = 0) => [Math.cos(angle) * radius, y, Math.sin(angle) * radius];

  /** The smallest upright rectangle around projected points, widened by a margin. It rules out most shapes cheaply. */
  function bounds(points, margin = 0) {
    const [left, right] = d3.extent(points, point => point.x);
    const [top, bottom] = d3.extent(points, point => point.y);
    return (x, y) => x >= left - margin && x <= right + margin && y >= top - margin && y <= bottom + margin;
  }

  function plate(corners, fill, data, { alpha = 1, stroke = ground } = {}) {
    const points = corners.map(project);
    shapes.push({
      depth: d3.mean(points, point => point.depth), draw() {
        context.beginPath();
        points.forEach(({ x, y }, at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
        context.closePath();
        context.globalAlpha = alpha;
        context.fillStyle = fill;
        context.fill();
        if (stroke) {
          context.lineWidth = .5 * hair;
          context.strokeStyle = stroke;
          context.stroke();
        }
        context.globalAlpha = 1;
        const near = bounds(points);
        const polygon = points.map(({ x, y }) => [x, y]);
        hit(data, (x, y) => near(x, y) && d3.polygonContains(polygon, [x, y]));
      }
    });
  }

  function block({ alpha = 1, deep, tall, wide, x, z }, shade, data) {
    const floor = [[x, 0, z], [x + wide, 0, z], [x + wide, 0, z + deep], [x, 0, z + deep]];
    const roof = floor.map(([a, , b]) => [a, tall, b]);
    for (let at = 0; at < 4; at++) {
      const next = (at + 1) % 4;
      plate([floor[at], floor[next], roof[next], roof[at]], d3.color(shade).darker(at % 2 ? 1.25 : .67).formatHex(), data, { alpha });
    }
    plate(roof, shade, data, { alpha });
  }

  function orb(position, size, shade, data, ring) {
    const { depth, scale, x, y } = project(position);
    const radius = Math.max(2, size * scale);
    shapes.push({
      depth, draw() {
        const fill = context.createRadialGradient(x - radius * .3, y - radius * .42, 0, x, y, radius);
        fill.addColorStop(0, '#ffffff');
        fill.addColorStop(.23, shade);
        fill.addColorStop(1, d3.color(shade).darker(1.7).formatHex());
        context.beginPath();
        context.arc(x, y, radius, 0, turn);
        context.fillStyle = fill;
        context.fill();
        context.strokeStyle = ring ? chosenShade : shade;
        context.lineWidth = (ring ? 1.3 : .7) * hair;
        context.stroke();
        if (data.id !== undefined)
          live(data.id, x, y, radius);
        hit(data, (u, v) => Math.hypot(u - x, v - y) <= Math.max(5, radius));
      }
    });
  }

  /** A link is one hairline. A strong one is a bundle of them, each with ends of its own, so nothing behind it is hidden. */
  function bridge(from, to, { alpha = .75, arrow = true, beside = [], data, lift = 0, moving = false, shade }) {
    const route = (start, end) => d3.range(25).map(at => {
      const along = at / 24;
      const left = 1 - along;
      return project([left * start[0] + along * end[0], left * start[1] + along * end[1] + 4 * along * left * lift, left * start[2] + along * end[2]]);
    });
    const points = route(from, to);
    const strands = [points, ...beside.map(ends => route(...ends))];
    if (moving) {
      const [start, middle, end] = [points[0], points[12], points[24]].map(({ x, y }) => [x, y]);
      trace(start, end, shade, [0, 1].map(axis => 2 * middle[axis] - (start[axis] + end[axis]) / 2));
    }
    shapes.push({
      depth: points[12].depth, draw() {
        context.globalAlpha = alpha;
        context.lineCap = context.lineJoin = 'round';
        context.strokeStyle = shade;
        context.lineWidth = .8 * hair;
        for (const strand of strands) {
          context.beginPath();
          strand.forEach(({ x, y }, at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
          context.stroke();
        }
        if (arrow) {
          const [before, tip] = [points[19], points[20]];
          context.save();
          context.translate(tip.x, tip.y);
          context.rotate(Math.atan2(tip.y - before.y, tip.x - before.x));
          context.scale(hair, hair);
          context.fillStyle = shade;
          context.beginPath();
          context.moveTo(4, 0);
          context.lineTo(-3, -2.2);
          context.lineTo(-3, 2.2);
          context.closePath();
          context.fill();
          context.restore();
        }
        context.globalAlpha = 1;
        if (!data)
          return;
        const near = bounds(points, 12);
        hit(data, (x, y) => near(x, y) && points.slice(1).some((end, at) => {
          const start = points[at];
          const [across, down] = [end.x - start.x, end.y - start.y];
          const along = Math.max(0, Math.min(1, ((x - start.x) * across + (y - start.y) * down) / (across * across + down * down || 1)));
          return Math.hypot(x - start.x - along * across, y - start.y - along * down) < 3 + strands.length / 2;
        }));
      }
    });
  }

  function label(position, name, shade, data, priority) {
    labels.push({ ...project(position), data, name, priority, shade });
  }

  /** The name of a file. A file that agents edited a moment ago also carries their names, in red when there are several. */
  function nameFile(position, node, extra = {}) {
    const agents = scene.edited.has(node.id) ? agentsOf(node) : [];
    const name = agents.length ? `${agents.join(' + ')} / ${node.name}` : node.name;
    label(position, name, agents.length > 1 ? (light ? '#b42318' : '#ff8476') : shadeOf(node), { id: node.id, ...extra }, agents.length ? 1000 : marked(node) ? 500 : 1 + share(node));
  }

  function tiles(cells, { gap = .94, shade = shadeOf, side, tall }) {
    for (const { data: node, x0, x1, y0, y1 } of cells) {
      const top = tall(node);
      block({ deep: (y1 - y0) * gap, tall: top, wide: (x1 - x0) * gap, x: x0 - side / 2, z: y0 - side / 2 }, marked(node) ? chosenShade : shade(node), { id: node.id });
      const middle = [(x0 + x1 - side) / 2, top, (y0 + y1 - side) / 2];
      const { scale, x, y } = project(middle);
      place(node.id, x, y, Math.min(x1 - x0, y1 - y0) * scale / 2);
      nameFile(middle, node);
    }
  }

  /** How many links lead from each area to each other one. Beyond the limit, the areas with the most links stay. */
  function areaLinks(within) {
    const ends = new Map();
    const counted = new Map();
    for (const { a, b } of graph.edges) {
      const [from, to] = [graph.nodes[a].area, graph.nodes[b].area];
      if (!listed.has(a) || !listed.has(b) || !within && from === to)
        continue;
      for (const area of [from, to])
        ends.set(area, (ends.get(area) ?? 0) + 1);
      counted.set(`${from}\n${to}`, (counted.get(`${from}\n${to}`) ?? 0) + 1);
    }
    const busiest = new Set([...ends].sort((left, right) => right[1] - left[1]).slice(0, limits.areas).map(([area]) => area));
    const areas = graph.areas.filter(area => busiest.has(area));
    const matrix = areas.map(from => areas.map(to => counted.get(`${from}\n${to}`) ?? 0));
    return { areas, matrix, most: d3.max(matrix.flat()) ?? 0 };
  }

  const between = (from, to, count) => ({ pair: [from, to], tip: `${from} → ${to} · ${count} ${count === 1 ? 'link' : 'links'}` });
  const weightOf = (from, to) => !chosenPair || chosenPair[0] === from && chosenPair[1] === to ? .92 : .1;

  function wheel() {
    const { areas, matrix, most } = areaLinks(false);
    if (!most)
      return 'No links between these areas';
    const chords = d3.chordDirected().padAngle(.025).sortSubgroups(d3.descending)(matrix);
    for (const { endAngle, index, startAngle, value } of chords.groups) {
      if (!value)
        continue;
      const area = areas[index];
      const shade = areaColor(area);
      const data = { area, tip: `${area} · ${value} link ends` };
      const steps = Math.ceil((endAngle - startAngle) * 34);
      for (let at = 0; at < steps; at++) {
        const start = startAngle + at * (endAngle - startAngle) / steps;
        const end = start + (endAngle - startAngle) / steps;
        plate([onCircle(start, 1), onCircle(end, 1), onCircle(end, 1, -.09), onCircle(start, 1, -.09)], d3.color(shade).darker(.9).formatHex(), data, { stroke: undefined });
        plate([onCircle(start, .9), onCircle(end, .9), onCircle(end, 1), onCircle(start, 1)], shade, data, { stroke: undefined });
      }
      label(onCircle((startAngle + endAngle) / 2, 1.09, .06), area, shade, data, value);
    }
    const along = ({ endAngle, startAngle }, share) => onCircle(startAngle + (endAngle - startAngle) * share, .89);
    for (const { source, target } of chords) {
      const [from, to, count] = [areas[source.index], areas[target.index], matrix[source.index][target.index]];
      const strength = Math.sqrt(count / most);
      // The hairlines of a link spread over the arcs on which it starts and ends, the more links the more of them.
      const strands = Math.round(strength * 9);
      const beside = d3.range(strands).filter(at => at * 2 !== strands - 1).map(at => [along(source, (at + .5) / strands), along(target, 1 - (at + .5) / strands)]);
      bridge(along(source, .5), along(target, .5), { alpha: weightOf(from, to) * (beside.length ? .8 : 1), beside, data: between(from, to, count), lift: .12 + .6 * strength, shade: areaColor(from) });
    }
  }

  function matrix() {
    const { areas, matrix: rows, most } = areaLinks(true);
    if (!most)
      return 'No links among these files';
    const step = 1.6 / areas.length;
    areas.forEach((area, row) => {
      const shade = areaColor(area);
      const middle = -.8 + (row + .5) * step;
      label([-.88, 0, middle], area, shade, { area, tip: area }, 1);
      label([middle, 0, -.88], area, shade, { area, tip: area }, 1);
      rows[row].forEach((count, column) => {
        if (count)
          block({ alpha: weightOf(area, areas[column]), deep: step * .89, tall: .04 + .78 * Math.sqrt(count / most), wide: step * .89, x: column * step - .8, z: row * step - .8 }, shade, between(area, areas[column], count));
      });
    });
  }

  // Commits climb a spiral from the oldest at the bottom to the newest at the top.
  function history() {
    const commits = graph.commits.map(({ at, files }, index) => ({ at, files: files.filter(id => listed.has(id)), index })).filter(item => item.files.length);
    if (!commits.length)
      return 'No commit touched these files';
    const most = d3.max(commits, item => item.files.length);
    const recent = commits.slice(-limits.commits);
    let before;
    recent.forEach(({ at, files, index }, step) => {
      const along = step / Math.max(1, recent.length - 1);
      const position = onCircle(along * 2.5 * turn, .52 + .43 * along, along * .85 - .35);
      const chosen = index === frame;
      const shade = chosen ? chosenShade : color(graph.nodes[files[0]]);
      const name = `${new Date(at * 1000).toISOString().slice(0, 10)} · ${files.length} ${files.length === 1 ? 'file' : 'files'}`;
      const data = { frame: index, tip: name };
      if (before)
        bridge(before, position, { alpha: .55, arrow: false, shade: muted });
      before = position;
      orb(position, .016 + .042 * Math.sqrt(files.length / most), shade, data, chosen);
      if (chosen || step % Math.ceil(recent.length / 8) === 0 || step === recent.length - 1)
        label(position, name, shade, data, chosen ? 1000 : step + 1);
    });
  }

  function pairs() {
    const found = graph.hidden.filter(({ a, b }) => listed.has(a) && listed.has(b) && (active === undefined || active === a || active === b)).slice(0, limits.pairs);
    if (!found.length)
      return 'No files that change together without a link';
    found.forEach(({ a, b, count }, at) => {
      const strength = count / found[0].count;
      const y = .78 - at * 1.45 / Math.max(1, found.length - 1);
      const ends = [[a, b, [-.68, y, strength - .5]], [b, a, [.68, y, strength - .5]]];
      bridge(ends[0][2], ends[1][2], { alpha: .8, arrow: false, data: { id: a, other: b, tip: `${graph.nodes[a].path} ↔ ${graph.nodes[b].path} · ${count} commits` }, lift: .06, shade: shadeOf(graph.nodes[a]), beside: d3.range(1, 1 + Math.round(strength * 4)).map(at => [-.68, .68].map((x, end) => [x, ends[end][2][1] + at * .011, ends[end][2][2]])) });
      for (const [id, other, position] of ends) {
        const node = graph.nodes[id];
        orb(position, .025, shadeOf(node), { id, other }, marked(node));
        nameFile(position, node, { other });
      }
    });
  }

  function links(places, relations) {
    for (const [from, to] of relations.slice(0, limits.bridges)) {
      const own = from === active || to === active;
      bridge(places.get(from), places.get(to), {
        alpha: active === undefined ? .48 : own ? .97 : .12, data: { id: from, other: to, tip: `${graph.nodes[from].path} → ${graph.nodes[to].path}` }, lift: .065, moving: own, shade: shadeOf(graph.nodes[from])
      });
    }
    const [least, growth] = view === 'bubbles' ? [.044, .126] : [.022, .045];
    for (const [id, [x, y, z]] of places) {
      const node = graph.nodes[id];
      const radius = least + growth * share(node);
      orb([x, y, z], radius, shadeOf(node), { id }, marked(node));
      nameFile([x, y + radius + .04, z], node);
    }
  }

  // Each ring holds the files that reach the chosen one in the same number of steps.
  function impact() {
    const seed = listed.has(active) ? active : list[0].id;
    const steps = new Map([[seed, 0]]);
    const relations = [];
    for (const id of steps.keys()) {
      for (const user of graph.ins[id])
        if (listed.has(user) && !steps.has(user) && steps.size < limits.reached) {
          steps.set(user, steps.get(id) + 1);
          relations.push([user, id]);
        }
    }
    const rings = d3.groups(steps.keys(), id => steps.get(id));
    const places = new Map();
    for (const [level, ids] of rings)
      ids.forEach((id, at) => places.set(id, onCircle(turn * at / ids.length + level * .26, level ? Math.min(1, .32 + level * .18) : 0, .6 - 1.12 * level / Math.max(1, rings.length - 1))));
    links(places, relations);
  }

  function network() {
    const groups = d3.groups(list, node => node.area);
    const alone = groups.length === 1;
    const places = new Map();
    groups.forEach(([, nodes], group) => {
      const [left, , deep] = onCircle(turn * group / groups.length, alone ? 0 : .68);
      nodes.forEach((node, at) => {
        const [x, y, z] = onCircle(2.4 * at, Math.sqrt((at + .2) / nodes.length) * (alone ? .9 : .28), .86 * share(node) - .25);
        places.set(node.id, [left + x, y, deep + z]);
      });
    });
    links(places, graph.edges.filter(({ a, b }) => places.has(a) && places.has(b)).map(({ a, b }) => [a, b]));
  }

  const scenes = {
    bubbles: () => links(new Map(layout.map(({ id, x, y }) => [id, [(x / width - .5) * 1.9, .8 * share(graph.nodes[id]) - .24, (y / height - .5) * 1.9]])), []),
    city: () => tiles(treemap(1.65, 1.65, .009, .019).leaves(), { gap: .95, side: 1.65, tall: node => .035 + share(node) * .83 }),
    files() {
      const across = Math.ceil(Math.sqrt(list.length));
      const step = 1.56 / across;
      const cells = list.map((data, at) => ({ data, x0: (at % across) * step, x1: (at % across + 1) * step, y0: Math.floor(at / across) * step, y1: (Math.floor(at / across) + 1) * step }));
      tiles(cells, { side: 1.56, tall: node => .025 + share(node) * .77 });
    },
    heatmap: () => tiles(treemap(1.56, 1.56, .004, 0).leaves(), { shade: node => d3.color(d3.interpolateInferno(.3 + .62 * share(node))).formatHex(), side: 1.56, tall: node => .025 + share(node) * .48 }),
    history, impact, matrix, network, pairs, wheel
  };

  function drawLabels() {
    const placed = [];
    const used = new Set();
    context.font = `600 11px ${scene.font}`;
    for (const { data, name, priority, shade, ...point } of labels.sort((left, right) => right.priority - left.priority || right.depth - left.depth)) {
      const room = Math.min(width * .34, 190, context.measureText(name).width + 14);
      const x = Math.max(room / 2 + 3, Math.min(width - room / 2 - 3, point.x));
      const y = point.y - 13;
      if (y < 12 || y > height - 12 || used.has(name) && priority < 2 || placed.some(other => Math.abs(x - other.x) < (room + other.room) / 2 + 4 && Math.abs(y - other.y) < 20))
        continue;
      used.add(name);
      placed.push({ room, x, y });
      context.fillStyle = scene.tones?.ground ?? (light ? '#f8fbfff2' : '#0b1427e8');
      context.fillRect(x - room / 2, y - 9, room, 18);
      context.fillStyle = shade;
      context.fillRect(x - room / 2, y - 9, 3, 18);
      text(name, x + 1.5, y, 11, { color: ink, weight: 600, width: room - 10 });
      hit(data, (u, v) => Math.abs(u - x) < room / 2 && Math.abs(v - y) < 9);
      if (placed.length >= limits.labels)
        break;
    }
  }

  const nothing = scenes[view]();
  if (nothing)
    return text(nothing, width / 2, height / 2, 13, { color: muted, width: width - 16 });
  for (const { draw } of shapes.sort((left, right) => left.depth - right.depth))
    draw();
  drawLabels();
};
