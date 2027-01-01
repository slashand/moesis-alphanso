// The drawings of the project pictures. Each takes the same read-only figures, paints on a canvas and reports which file,
// area or pair lies under a point. D3 computes the layouts. Nothing here reads or changes the project.
window.moesisAtlasPlots = (() => {
  'use strict';
  const d3 = window.d3;
  const { travel } = window.moesisAtlasAnalysis();
  const metrics = {
    links: 'Direct links', users: 'Direct users', uses: 'Dependencies', reach: 'Files that reach it', commits: 'Commits', heat: 'Lines × commits', rank: 'Centrality', hidden: 'Changed together', lines: 'Lines', symbols: 'Declarations'
  };
  const titles = {
    bubbles: 'Bubbles', heatmap: 'Heatmap', city: 'City', network: 'Network', impact: 'Impact', wheel: 'Flow wheel', matrix: 'Matrix', pairs: 'Changed together', history: 'History', files: 'Files'
  };
  const historyMetrics = ['commits', 'heat', 'hidden'];
  const palette = ['#4cd5fc', '#a792ff', '#4fe1ad', '#ffb261', '#f37698', '#8aaafb', '#f3d16a', '#4dd1c8', '#cb8efc', '#ff986c', '#73c5f6', '#a3dc67', '#fe82bb', '#d4a37c', '#8dcdd3', '#baabc7', '#a2b6cf', '#9bb8ab'];
  const outgoing = '#ffa94d';
  const incoming = '#45ecbb';

  const number = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 3 });
  const last = path => path.slice(path.lastIndexOf('/') + 1);
  const cut = (text, length) => text.length > length ? `${text.slice(0, Math.max(length - 1, 1))}…` : text;
  const fade = (color, alpha) => {
    const { b, g, r } = d3.rgb(color);
    return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${alpha})`;
  };

  const painters = {
    bubbles({ color, context, focused, graph, hair, hit, ink, layout, light, live, metric, muted, text }) {
      for (const { id, r, x, y } of layout) {
        const node = graph.nodes[id];
        const shade = color(node);
        const chosen = focused(id);
        const fill = context.createRadialGradient(x - r * .23, y - r * .29, r * .02, x, y, r);
        fill.addColorStop(0, fade(shade, light ? .32 : .2));
        fill.addColorStop(.74, fade(shade, light ? .2 : .095));
        fill.addColorStop(1, fade(shade, light ? .43 : .32));
        context.beginPath();
        context.arc(x, y, r, 0, Math.PI * 2);
        context.fillStyle = fill;
        context.fill();
        context.strokeStyle = chosen ? ink : fade(shade, .88);
        context.lineWidth = (chosen ? 1.5 : .8) * hair;
        context.stroke();
        live(id, x, y, r);
        if (r >= 17) {
          const size = Math.min(25, Math.max(10, r * .33));
          text(cut(node.name.replace(/\.[^.]+$/, ''), Math.floor(r * 1.75 / (size * .47))), x, y - (r > 28 ? size * .6 : 0), size * .85, { color: ink, weight: 600, width: r * 1.74 });
          if (r > 28)
            text(number(node[metric]), x, y + size * .58, size, { color: shade, weight: 700 });
          if (r > 55)
            text(last(node.area), x, y + size * 1.69, Math.min(14, r * .14), { color: muted, weight: 400, width: r * 1.32 });
        }
        hit({ id }, (u, v) => (x - u) ** 2 + (y - v) ** 2 <= r * r);
      }
    },

    heatmap({ color, context, focused, ground, hair, height, hitBox, ink, line, list, live, metric, rect, text, treemap, width }) {
      const peak = d3.max(list, node => node[metric]) || 1;
      const root = treemap(width, height, 2, 21);
      for (const group of root.children ?? []) {
        const { x0, x1, y0, y1 } = group;
        rect(x0, y0, x1 - x0, y1 - y0, line);
        if (x1 - x0 > 58 && y1 - y0 > 20)
          text(`${last(group.data.name)}   ${group.leaves().length}`, x0 + 5, y0 + 10, 12, { align: 'left', color: ink, weight: 600, width: x1 - x0 - 10 });
      }
      for (const { data: node, x0: x, x1, y0: y, y1 } of root.leaves()) {
        const wide = x1 - x;
        const tall = y1 - y;
        if (wide <= 0 || tall <= 0)
          continue;
        rect(x, y, wide, tall, ground);
        rect(x, y, wide, tall, fade(color(node), .34 + .48 * Math.sqrt(node[metric] / peak)));
        if (focused(node.id)) {
          context.strokeStyle = ink;
          context.lineWidth = 1.3 * hair;
          context.strokeRect(x + 1, y + 1, wide - 2, tall - 2);
        }
        live(node.id, x + wide / 2, y + tall / 2, Math.min(wide, tall) / 2 - 4);
        if (wide > 47 && tall > 22)
          text(cut(node.name, Math.floor(wide / 7)), x + 4, y + 12, 11, { align: 'left', color: ink, weight: 600, width: wide - 8 });
        if (wide > 45 && tall > 43)
          text(number(node[metric]), x + 4, y + 31, 13, { align: 'left', color: ink, weight: 700, width: wide - 8 });
        hitBox({ id: node.id }, x, y, wide, tall);
      }
    },

    // The base of a building follows its lines and the height its figure. Points are turned and tilted around the middle
    // and drawn without perspective, so equal figures look equal everywhere.
    city({ active, angle, color, context, focused, graph, ground, hair, height, hit, ink, line, list, live, metric, muted, rect, text, tilt, trace, treemap, width }) {
      const across = 900;
      const deep = 680;
      const [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
      const [flat, steep] = [Math.cos(tilt), Math.sin(tilt)];
      const place = (x, z, y = 0) => {
        const back = (x - across / 2) * sine + (z - deep / 2) * cosine;
        return { depth: back * flat + y * steep, x: (x - across / 2) * cosine - (z - deep / 2) * sine, y: y * flat - back * steep };
      };
      const corners = [place(0, 0), place(across, 0), place(across, deep), place(0, deep)];
      const scale = Math.min((width - 32) / (d3.max(corners, point => point.x) * 2), (height - 25) / (2 * d3.max(corners, point => point.y) + 130));
      const screen = point => [width / 2 + point.x * scale, height / 2 + (58 - point.y) * scale];
      const face = (points, fill, stroke, thickness = 1) => {
        context.beginPath();
        points.forEach(([x, y], at) => at ? context.lineTo(x, y) : context.moveTo(x, y));
        context.closePath();
        context.fillStyle = fill;
        context.fill();
        context.strokeStyle = stroke;
        context.lineWidth = thickness * hair;
        context.stroke();
      };
      face(corners.map(screen), line, muted);
      const peak = d3.max(list, node => node[metric]) || 1;
      const tops = new Map();
      const buildings = treemap(across, deep, 4, 0).leaves().map(({ data: node, x0, x1, y0, y1 }) => ({ node, base: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], middle: [(x0 + x1) / 2, (y0 + y1) / 2] }))
        .sort((left, right) => place(...left.middle).depth - place(...right.middle).depth);
      for (const { base, middle, node } of buildings) {
        const tall = 6 + 117 * Math.sqrt(node[metric] / peak);
        const floor = base.map(point => screen(place(...point)));
        const roof = base.map(point => screen(place(...point, tall)));
        const chosen = focused(node.id);
        const shade = color(node);
        const faces = [];
        for (let at = 0; at < 4; at++) {
          const next = (at + 1) % 4;
          // A wall whose roof edge runs to the right faces away.
          if (roof[at][0] < roof[next][0])
            continue;
          const wall = [roof[at], roof[next], floor[next], floor[at]];
          face(wall, d3.color(shade).darker(at % 2 ? 1.65 : .85).formatHex(), chosen ? ink : ground, .5);
          faces.push(wall);
        }
        face(roof, chosen ? ink : shade, chosen ? shade : ground, chosen ? 1.2 : .5);
        faces.push(roof);
        hit({ id: node.id }, (x, y) => faces.some(points => d3.polygonContains(points, [x, y])));
        const top = screen(place(...middle, tall));
        tops.set(node.id, top);
        live(node.id, ...top, 9);
      }
      const near = active === undefined ? [] : [...new Set([...graph.ins[active], ...graph.outs[active]])];
      for (const id of near.slice(0, 60)) {
        const [from, to] = [tops.get(active), tops.get(id)];
        if (!from || !to)
          continue;
        const user = graph.ins[active].includes(id);
        const bend = [(from[0] + to[0]) / 2, Math.min(from[1], to[1]) - 45];
        context.beginPath();
        context.moveTo(...from);
        context.quadraticCurveTo(...bend, ...to);
        context.strokeStyle = fade(user ? incoming : outgoing, .7);
        context.lineWidth = .8 * hair;
        context.stroke();
        trace(user ? to : from, user ? from : to, user ? incoming : outgoing, bend);
      }
      const labels = [];
      for (const node of [...list].sort((left, right) => Number(focused(right.id)) - Number(focused(left.id)) || right[metric] - left[metric])) {
        const [x, y] = tops.get(node.id) ?? [];
        if (x === undefined || labels.length >= 6 || labels.some(([u, v]) => Math.abs(x - u) < 156 && Math.abs(y - v) < 42))
          continue;
        const words = `${cut(node.name, 20)}  ${number(node[metric])}`;
        const wide = words.length * 6.4 + 16;
        const left = Math.max(0, Math.min(width - wide, x - wide / 2));
        text(words, left + wide / 2, y - 12, 11.5, { color: ink, halo: ground, weight: 600, width: wide });
        labels.push([x, y]);
      }
    },

    network(pen) {
      const { arrow, color, disc, focused, graph, ground, height, ink, list, metric, muted, rect, text, trace, width } = pen;
      const active = pen.active ?? list[0].id;
      const nodes = list.slice(0, 80);
      const peak = d3.max(nodes, node => node[metric]) || 1;
      const points = nodes.map((node, at) => ({ id: node.id, x: width * (.5 + .31 * Math.sin(at * 2.4)), y: height * (.5 + .33 * Math.cos(at * 2.4)), r: 5 + 13 * Math.sqrt(node[metric] / peak) }));
      const byId = new Map(points.map(point => [point.id, point]));
      if (byId.has(active))
        Object.assign(byId.get(active), { fx: width / 2, fy: height / 2 });
      const links = graph.edges.filter(({ a, b }) => byId.has(a) && byId.has(b)).map(({ a, b }) => ({ source: a, target: b }));
      d3.forceSimulation(points).force('links', d3.forceLink(links).id(point => point.id).distance(84).strength(.22)).force('x', d3.forceX(width / 2).strength(.077)).force('y', d3.forceY(height / 2).strength(.105))
        .force('apart', d3.forceManyBody().strength(-175)).force('size', d3.forceCollide(point => point.r + 8)).stop().tick(110);
      for (const [field, limit] of [['x', width], ['y', height]]) {
        const [low, high] = d3.extent(points, point => point[field]);
        for (const point of points)
          point[field] = low === high ? limit / 2 : 38 + (point[field] - low) * (limit - 76) / (high - low);
      }
      for (const { source, target } of links) {
        const near = source.id === active || target.id === active;
        const shade = source.id === active ? outgoing : target.id === active ? incoming : muted;
        if (near)
          trace([source.x, source.y], [target.x, target.y], shade);
        arrow(source, target, fade(shade, near ? .89 : .26));
      }
      for (const point of points)
        disc(point, color(graph.nodes[point.id]));
      const labels = [];
      for (const point of [...points].sort((left, right) => Number(focused(right.id)) - Number(focused(left.id)))) {
        if (labels.length > 17 || labels.some(other => Math.abs(point.x - other.x) < 133 && Math.abs(point.y - other.y) < 43))
          continue;
        const x = Math.max(63, Math.min(width - 63, point.x));
        text(cut(graph.nodes[point.id].name, 20), x, point.y + point.r + 10, 11.5, { color: ink, halo: ground, width: 118 });
        labels.push(point);
      }
    },

    impact(pen) {
      const { color, context, disc, graph, hair, height, ink, line, list, muted, text, trace, width } = pen;
      const root = pen.active ?? list[0].id;
      const walk = travel(root, graph.ins);
      const levels = d3.groups(walk.order.slice(1), id => Math.min(4, walk.distance.get(id)));
      const [middle, centre] = [width / 2, height / 2];
      const places = new Map([[root, { id: root, r: 25, x: middle, y: centre }]]);
      for (const [level, ids] of levels) {
        const radius = Math.min(width, height) * .43 * level / levels.length;
        const step = 2 * Math.PI / ids.length;
        context.strokeStyle = line;
        context.lineWidth = .7 * hair;
        context.beginPath();
        context.arc(middle, centre, radius, 0, Math.PI * 2);
        context.stroke();
        ids.forEach((id, at) => places.set(id, { id, x: middle + radius * Math.cos((at + .31) * step), y: centre + radius * Math.sin((at + .31) * step), r: Math.max(1.7, Math.min(9, radius * step * .4)) }));
      }
      for (const [id, point] of places) {
        if (id === root)
          continue;
        const parent = places.get(walk.parent.get(id));
        const shade = color(graph.nodes[id]);
        trace([parent.x, parent.y], [point.x, point.y], shade);
        context.beginPath();
        context.moveTo(point.x, point.y);
        context.lineTo(parent.x, parent.y);
        context.strokeStyle = fade(shade, .5);
        context.lineWidth = .7 * hair;
        context.stroke();
      }
      for (const [id, point] of places)
        disc(point, color(graph.nodes[id]));
      text(number(places.size - 1), middle, centre, 17, { color: '#081422', weight: 700 });
      text(cut(graph.nodes[root].name, 27), middle, centre + 43, 13, { color: ink, weight: 600 });
      levels.forEach(([level, ids], at) => text(`${level === 4 ? '4 or more steps' : level === 1 ? '1 step' : `${level} steps`} · ${ids.length}`, 10, 16 + at * 20, 12, { align: 'left', color: muted }));
      if (!levels.length)
        text('No file uses it that the index resolved', middle, centre + 68, 13, { color: muted });
    },

    wheel({ areaColor, chosenPair, context, graph, hair, height, hit, hitBox, ink, text, width }) {
      const { areas, cross, nodes } = graph;
      if (areas.length > 48 || !cross.length)
        return text(cross.length ? 'Too many areas for this picture. Use Matrix or Files.' : 'No link crosses an area', width / 2, height / 2, 14, { color: ink });
      const position = new Map(areas.map((area, at) => [area, at]));
      const counts = areas.map(() => areas.map(() => 0));
      for (const { a, b } of cross)
        counts[position.get(nodes[a].area)][position.get(nodes[b].area)]++;
      const radius = Math.min(width * .38, height * .405);
      const chords = d3.chordDirected().padAngle(.036).sortSubgroups(d3.descending)(counts);
      const arc = d3.arc().innerRadius(radius - 11).outerRadius(radius);
      const ribbon = d3.ribbonArrow().radius(radius - 14).headRadius(7);
      const [middle, centre] = [width / 2, height / 2];
      context.save();
      context.translate(middle, centre);
      for (const chord of chords) {
        const [from, to] = [areas[chord.source.index], areas[chord.target.index]];
        const shape = new Path2D(ribbon(chord));
        const strength = !chosenPair ? 1 : chosenPair[0] === from && chosenPair[1] === to ? 2 : .15;
        context.fillStyle = fade(areaColor(from), .2 * strength);
        context.fill(shape);
        context.lineWidth = .7 * hair;
        context.strokeStyle = fade(areaColor(from), Math.min(1, .75 * strength));
        context.stroke(shape);
        hit({ pair: [from, to], tip: `${from} → ${to} · ${chord.source.value}` }, (x, y) => {
          context.save();
          context.setTransform(1, 0, 0, 1, 0, 0);
          const inside = context.isPointInPath(shape, x - middle, y - centre);
          context.restore();
          return inside;
        });
      }
      const sides = [[], []];
      for (const group of chords.groups.filter(item => item.value)) {
        const area = areas[group.index];
        const turn = (group.startAngle + group.endAngle) / 2 - Math.PI / 2;
        context.fillStyle = areaColor(area);
        context.fill(new Path2D(arc(group)));
        sides[Number(Math.cos(turn) > 0)].push({ area, x: Math.cos(turn) * radius, y: Math.sin(turn) * radius });
      }
      context.restore();
      sides.forEach((side, right) => side.sort((a, b) => a.y - b.y).forEach((item, at) => {
        const x = middle + (right ? 1 : -1) * (radius + 16);
        const y = centre + (at - (side.length - 1) / 2) * Math.min(42, (height - 18) / side.length);
        context.beginPath();
        context.moveTo(middle + item.x, centre + item.y);
        context.lineTo(x, y);
        context.strokeStyle = areaColor(item.area);
        context.lineWidth = .7 * hair;
        context.stroke();
        text(cut(last(item.area), 23), x + (right ? 5 : -5), y, 12, { align: right ? 'left' : 'right', color: ink, weight: 600, width: Math.max(20, middle - radius - 23) });
        hitBox({ area: item.area, tip: item.area }, right ? x : 0, y - 10, middle - radius, 20);
      }));
    },

    matrix({ areaColor, chosenPair, context, graph, hair, height, hitBox, ink, line, muted, rect, text, width }) {
      const { areas, edges, nodes } = graph;
      const size = Math.min(35, (width - 138) / areas.length, (height - 93) / areas.length);
      if (size < 3)
        return text('Too many areas for this picture. Use Files.', width / 2, height / 2, 14, { color: ink });
      const left = 124 + (width - 128 - size * areas.length) / 2;
      const top = (height + 80 - size * areas.length) / 2;
      const counts = d3.rollup(edges, links => links.length, ({ a }) => nodes[a].area, ({ b }) => nodes[b].area);
      areas.forEach((from, row) => {
        const y = top + row * size;
        text(cut(last(from), 19), left - 7, y + size / 2, Math.min(11.5, size * .8), { align: 'right', color: ink, width: 116 });
        context.save();
        context.translate(left + (row + .5) * size, top - 6);
        context.rotate(-Math.PI * .4);
        text(cut(last(from), 15), 0, 0, Math.min(11, size * .8), { align: 'left', color: muted, width: 76 });
        context.restore();
        areas.forEach((to, column) => {
          const x = left + column * size;
          const count = counts.get(from)?.get(to) ?? 0;
          rect(x, y, size - 1, size - 1, count ? fade(areaColor(from), .26 + .72 * Math.min(1, Math.log(count + 1) / 4)) : line);
          if (count && size >= 15)
            text(String(count), x + size * .5, y + size * .5, Math.min(size * .5, 12), { color: ink, weight: 600 });
          if (chosenPair && from === chosenPair[0] && to === chosenPair[1]) {
            context.strokeStyle = ink;
            context.lineWidth = 1.3 * hair;
            context.strokeRect(x, y, size - 1, size - 1);
          }
          hitBox({ pair: [from, to], tip: `${from} → ${to} · ${count}` }, x, y, size, size);
        });
      });
    },

    pairs({ active, graph, height, hitBox, ink, line, muted, rect, text, width }) {
      const items = graph.hidden.filter(({ a, b }) => active === undefined || a === active || b === active);
      if (!items.length)
        return text(active === undefined ? 'No files changed together without a link' : 'This file has no such partner', width / 2, height / 2, 14, { color: ink });
      const bar = width * .26;
      text('SHARED COMMITS', width / 2, 16, 11, { color: muted, weight: 600 });
      items.slice(0, Math.floor((height - 38) / 46)).forEach(({ a, b, count }, at) => {
        const [left, right] = [graph.nodes[a], graph.nodes[b]];
        const y = 52 + at * 46;
        const size = Math.max(7, count / items[0].count * bar);
        rect(width / 2 - bar / 2, y - 12, bar, 24, line);
        rect(width / 2 - size / 2, y - 12, size, 24, '#ffc27a');
        text(String(count), width / 2, y, 13, { color: '#13121a', weight: 700 });
        text(left.name, width * .35, y, 13, { align: 'right', color: ink, width: width * .33 });
        text(right.name, width * .65, y, 13, { align: 'left', color: ink, width: width * .33 });
        hitBox({ id: a, other: b, tip: `${left.path} ↔ ${right.path} · ${count}` }, 0, y - 20, width, 42);
      });
    }
  };

  /** Paints one view and returns a function that names what lies under a point. */
  function paint(context, width, height, options) {
    const { active, colorBy, edited, font, graph, light, list, metric, other, tones, view, zoom = 1 } = options;
    /** One pixel of the screen, however far the picture is enlarged. */
    const hair = 1 / zoom;
    const ink = tones?.ink ?? (light ? '#071828' : '#f3f7ff');
    const ground = tones?.ground ?? (light ? '#f9fbff' : '#080f1b');
    const muted = tones?.muted ?? (light ? '#405266' : '#a5b7cc');
    const line = tones ? d3.interpolateRgb(ground, ink)(.12) : light ? '#dfebf4' : '#17263a';
    const hits = [];
    /** Where each file stands, so something can be drawn over the picture later. */
    const places = new Map();
    const hit = (data, test) => hits.push({ data, test });
    const hitBox = (data, x, y, wide, tall) => hit(data, (u, v) => u >= x && u < x + wide && v >= y && v < y + tall);
    const focused = id => id === active || id === other;
    const shade = color => light ? d3.color(color).darker(.93).formatHex() : color;
    const areaColor = area => shade(palette[Math.max(0, graph.areas.indexOf(area)) % palette.length]);

    function arrow(from, to, stroke) {
      const end = Math.hypot(to.y - from.y, to.x - from.x) - to.r - 2;
      context.save();
      context.translate(from.x, from.y);
      context.rotate(Math.atan2(to.y - from.y, to.x - from.x));
      context.strokeStyle = stroke;
      context.lineWidth = .8 * hair;
      context.beginPath();
      context.moveTo(from.r, 0);
      context.lineTo(end, 0);
      context.lineTo(end - 4, -2);
      context.moveTo(end, 0);
      context.lineTo(end - 4, 2);
      context.stroke();
      context.restore();
    }

    function color(node) {
      if (colorBy === 'area')
        return areaColor(node.area);
      if (colorBy === 'finding')
        return shade(node.cycle >= 0 ? '#ff788d' : node.hidden ? '#ffc275' : node.links ? '#57e2bb' : '#94a5be');
      if (active === undefined)
        return shade('#8d99ae');
      return shade(node.id === active ? '#fbc35d' : graph.ins[active].includes(node.id) ? '#4ee6b7' : graph.outs[active].includes(node.id) ? '#79b6ff' : '#8d99ae');
    }

    /** Marks a file that an agent edited a moment ago. */
    function live(id, x, y, r) {
      places.set(id, { r, x, y });
      if (!edited.has(id))
        return;
      context.save();
      context.beginPath();
      context.arc(x, y, Math.max(5, r) + 3, 0, Math.PI * 2);
      context.setLineDash([4, 3]);
      context.strokeStyle = light ? '#b45309' : '#ffd166';
      context.lineWidth = 1.1 * hair;
      context.stroke();
      context.restore();
    }

    function disc({ id, r, x, y }, fill) {
      context.beginPath();
      context.arc(x, y, r, 0, Math.PI * 2);
      context.fillStyle = fill;
      context.fill();
      context.lineWidth = (focused(id) ? 1.5 : .7) * hair;
      context.strokeStyle = focused(id) ? ink : ground;
      context.stroke();
      live(id, x, y, r);
      hit({ id }, (u, v) => Math.hypot(x - u, y - v) < Math.max(r + 2, 4));
    }

    function rect(x, y, wide, tall, fill) {
      context.fillStyle = fill;
      context.fillRect(x, y, wide, tall);
    }

    function text(words, x, y, size, { align = 'center', color: fill = ink, halo, weight = 500, width: room = 1e4 } = {}) {
      context.font = `${weight} ${size}px ${font}`;
      context.textBaseline = 'middle';
      context.textAlign = align;
      if (halo) {
        context.lineJoin = 'round';
        context.lineWidth = 4;
        context.strokeStyle = halo;
        context.strokeText(words, x, y, room);
      }
      context.fillStyle = fill;
      context.fillText(words, x, y, room);
    }

    function treemap(across, deep, gap, top) {
      const children = d3.groups(list, node => node.area).map(([name, nodes]) => ({ name, children: nodes }));
      const root = d3.hierarchy({ children }).sum(node => node.children ? 0 : Math.max(1, view === 'city' ? node.lines : node[metric])).sort((left, right) => right.value - left.value);
      return d3.treemap().size([across, deep]).paddingInner(gap).paddingTop(node => node.depth === 1 ? top : 0)(root);
    }

    rect(0, 0, width, height, ground);
    if (typeof view === 'string' && Object.hasOwn(options.spatial ? titles : painters, view) &&
      (list.length || !options.spatial && ['matrix', 'pairs', 'wheel'].includes(view)))
      (options.spatial ? window.moesisAtlasSpace : painters[view])({ ...options, areaColor, arrow, color, context, disc, focused, ground, hair, height, hit, hitBox, ink, line, live, muted, place: (id, x, y, r) => places.set(id, { r, x, y }), rect, text, treemap, width });
    else
      text('No file matches', width / 2, height / 2, 15, { color: muted });
    return Object.assign((x, y) => hits.findLast(item => item.test(x, y))?.data, { places });
  }

  return { historyMetrics, metrics, number, paint, palette, titles };
})();
