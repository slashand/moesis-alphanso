// The arithmetic behind the project pictures: who depends on whom, what changed together and where to look first. It is
// one self-contained function, because the page also runs its source in a background worker.
window.moesisAtlasAnalysis = function() {
  'use strict';

  /** Follows links from one file, nearest first. `adjacent` holds either the users or the dependencies of every file. */
  function travel(start, adjacent) {
    const distance = new Map([[start, 0]]);
    const parent = new Map();
    const order = [start];
    for (let at = 0; at < order.length; at++)
      for (const next of adjacent[order[at]])
        if (!distance.has(next)) {
          parent.set(next, order[at]);
          distance.set(next, distance.get(order[at]) + 1);
          order.push(next);
        }
    return {
      distance, order, parent,
      path(target) {
        if (!distance.has(target))
          return [];
        const steps = [target];
        while (parent.has(steps.at(-1)))
          steps.push(parent.get(steps.at(-1)));
        return steps.reverse();
      }
    };
  }

  /** Groups of files that reach each other, the largest first. Iterative, so a deep project cannot exhaust the stack. */
  function cycleGroups(ins, outs) {
    const marked = new Set();
    const finished = [];
    for (let start = 0; start < outs.length; start++) {
      const stack = [start];
      while (stack.length) {
        const item = stack.pop();
        if (item < 0) {
          finished.push(~item);
          continue;
        }
        if (marked.has(item))
          continue;
        marked.add(item);
        stack.push(~item);
        for (const next of outs[item])
          if (!marked.has(next))
            stack.push(next);
      }
    }
    marked.clear();
    const groups = [];
    for (const start of finished.reverse()) {
      if (marked.has(start))
        continue;
      const group = [];
      const stack = [start];
      marked.add(start);
      while (stack.length) {
        const item = stack.pop();
        group.push(item);
        for (const previous of ins[item])
          if (!marked.has(previous)) {
            marked.add(previous);
            stack.push(previous);
          }
      }
      if (group.length > 1)
        groups.push(group);
    }
    return groups.sort((left, right) => right.length - left.length);
  }

  /** How central each file is, as PageRank with damping 0.85 over 40 rounds. The average is 1. */
  function ranks(outs) {
    const total = outs.length;
    let rank = new Float64Array(total).fill(1);
    for (let round = 0; round < 40; round++) {
      const next = new Float64Array(total);
      let loose = 0;
      outs.forEach((targets, at) => {
        if (!targets.length)
          loose += rank[at];
        for (const target of targets)
          next[target] += .85 * rank[at] / targets.length;
      });
      rank = next.map(value => value + .15 + .85 * loose / total);
    }
    return rank;
  }

  /** How many files reach each file through one or more links. */
  function reachOf(ins) {
    const mark = new Uint32Array(ins.length);
    const queue = new Uint32Array(ins.length);
    return ins.map((_, start) => {
      mark[start] = start + 1;
      queue[0] = start;
      let end = 1;
      for (let at = 0; at < end; at++)
        for (const next of ins[queue[at]])
          if (mark[next] !== start + 1) {
            mark[next] = start + 1;
            queue[end++] = next;
          }
      return end - 1;
    });
  }

  /** Everything the pictures need, from the facts of the host. */
  function analyse(atlas) {
    const total = atlas.files.length;
    const ins = Array.from({ length: total }, () => []);
    const outs = Array.from({ length: total }, () => []);
    const edges = atlas.links.map(([a, b, line, kind]) => {
      ins[b].push(a);
      outs[a].push(b);
      return { a, b, kind, line };
    });
    const cycles = cycleGroups(ins, outs);
    const rank = ranks(outs);
    const reach = reachOf(ins);
    const short = path => path.slice(path.lastIndexOf('/') + 1);
    const named = new Map();
    for (const { path } of atlas.files)
      named.set(short(path), (named.get(short(path)) ?? 0) + 1);
    // A name that several files share says which part it is in.
    const nameOf = ({ area, path }) => named.get(short(path)) > 1 && path.includes('/') ? `${short(area || path.slice(0, path.lastIndexOf('/')))}/${short(path)}` : short(path);
    const nodes = atlas.files.map((file, id) => ({
      ...file, id, name: nameOf(file), cycle: -1, uses: outs[id].length, users: ins[id].length, links: outs[id].length + ins[id].length,
      rank: Number(rank[id].toFixed(3)), reach: reach[id], heat: file.commits * file.lines, hidden: 0
    }));
    cycles.forEach((group, at) => {
      for (const id of group)
        nodes[id].cycle = at;
    });
    const pairs = atlas.pairs.slice().sort((left, right) => right.count - left.count);
    const hidden = pairs.filter(({ a, b }) => !outs[a].includes(b) && !outs[b].includes(a));
    for (const { a, b } of hidden) {
      nodes[a].hidden++;
      nodes[b].hidden++;
    }
    const sizes = new Map();
    for (const { area } of nodes)
      sizes.set(area, (sizes.get(area) ?? 0) + 1);
    return {
      areas: [...sizes].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map(([area]) => area),
      commits: atlas.commits.slice().sort((left, right) => left.at - right.at), cross: edges.filter(({ a, b }) => nodes[a].area !== nodes[b].area), cycles, edges, hidden, history: atlas.history, identity: atlas.identity,
      ins, isolated: nodes.filter(node => !node.links), nodes, omitted: atlas.omitted, outs, pairs, partial: atlas.partial
    };
  }

  /** Where to look first. Each finding names its figures and what they do not prove. */
  function findings(graph) {
    const { cross, cycles, hidden, isolated, nodes, outs } = graph;
    const found = [];
    if (!nodes.length)
      return found;
    const top = (key, among = nodes) => among.reduce((best, node) => node[key] > best[key] ? node : best);
    const add = (title, node, view, metric, note, action, more = {}) => found.push({ title, id: node.id, view, metric, note, action, filter: 'all', ...more });
    const hub = top('users');
    if (hub.users)
      add('Most direct users', hub, 'impact', 'users', `${hub.path} has ${hub.users} direct ${hub.users === 1 ? 'user' : 'users'}. ${hub.reach} ${hub.reach === 1 ? 'file reaches' : 'files reach'} it through one or more links.`, 'Follow a route to a consumer before you change what it exports.');
    cycles.slice(0, 5).forEach((group, at) => {
      const node = top('rank', group.map(id => nodes[id]));
      const inner = group.reduce((sum, id) => sum + outs[id].filter(next => nodes[next].cycle === at).length, 0);
      add(`Cycle of ${group.length} files`, node, 'network', 'rank', `${node.path} belongs to a group in which every file reaches every other one, with ${inner} links inside.`, 'Look at the loop below. References that only name types have no effect at run time.', { filter: `cycle${at}` });
    });
    for (const { a, b, count } of hidden.slice(0, 3))
      add(`Changed together ${count} times`, nodes[a], 'pairs', 'hidden', `${nodes[a].name} and ${nodes[b].name} share ${count} commits and have no direct link.`, 'Compare both rates. A shared contract or a test often explains it.', { other: b });
    const hot = top('heat');
    if (hot.heat)
      add('Largest and most changed', hot, 'heatmap', 'heat', `${hot.path} has ${hot.lines.toLocaleString('en-US')} lines and ${hot.commits} recorded commits.`, 'Read its history first. Lines times commits sets an order of reading. It is no probability of a defect.');
    if (cross.length) {
      const counts = new Map();
      for (const { a, b } of cross) {
        const key = JSON.stringify([nodes[a].area, nodes[b].area]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const [key, count] = [...counts].reduce((best, item) => item[1] > best[1] ? item : best);
      const [from, to] = JSON.parse(key);
      const link = cross.find(({ a, b }) => nodes[a].area === from && nodes[b].area === to);
      add('Busiest boundary', nodes[link.a], 'matrix', 'links', `${count} links go from ${from} to ${to}.`, 'Read the lines behind that cell. A dependency is no violation by itself.', { other: link.b });
    }
    if (isolated.length)
      add('Files without a link', isolated[0], 'files', 'lines', `${isolated.length} files have no link that the index resolved.`, 'Look for entry points and code that is loaded by name before you draw a conclusion.', { filter: 'isolated' });
    return found;
  }

  /** What differs between two readings of the same project. */
  function difference(before, after) {
    const known = new Map(before.nodes.map(node => [node.path, node]));
    const present = new Set(after.nodes.map(node => node.path));
    const linksOf = graph => new Set(graph.edges.map(({ a, b }) => `${graph.nodes[a].path}\n${graph.nodes[b].path}`));
    const earlier = linksOf(before);
    const later = linksOf(after);
    const gained = [...later].filter(key => !earlier.has(key));
    const lost = [...earlier].filter(key => !later.has(key));
    const added = after.nodes.filter(node => !known.has(node.path));
    const changed = after.nodes.filter(node => known.has(node.path) && ['commits', 'fingerprint', 'lines', 'symbols'].some(key => known.get(node.path)[key] !== node[key]));
    const touched = new Set([...added, ...changed].map(node => node.path));
    for (const path of [...gained, ...lost].flatMap(key => key.split('\n')))
      if (present.has(path))
        touched.add(path);
    return { added: added.length, gained: gained.length, lost: lost.length, removed: before.nodes.filter(node => !present.has(node.path)).length, touched };
  }

  /** Packs circles into a rectangle in fixed steps from the same start, so the same files keep their places. */
  function bubbles(items, width, height) {
    const spread = Math.sqrt(items.length);
    const circles = items.map(({ id, value }, at) => ({
      id, r: Math.pow(value + .65, .41), x: width / 2 + Math.sqrt(at) * Math.cos(at * 2.4) * width / spread * .43, y: height / 2 + Math.sqrt(at) * Math.sin(at * 2.4) * height / spread * .43
    }));
    const scale = Math.sqrt(width * height * .65 / (Math.PI * circles.reduce((sum, { r }) => sum + r * r, 0)));
    for (const circle of circles)
      circle.r = Math.min(Math.min(width, height) * .215, circle.r * scale);
    for (let step = 0; step < 125; step++)
      for (let at = 0; at < circles.length; at++) {
        const a = circles[at];
        for (let other = 0; other < at; other++) {
          const b = circles[other];
          const x = a.x - b.x;
          const y = a.y - b.y;
          const apart = a.r + b.r + 2.8;
          if (x * x + y * y >= apart * apart)
            continue;
          const length = Math.hypot(x, y) || .001;
          const push = (apart - length) / length;
          const share = b.r / (a.r + b.r);
          a.x += x * push * share;
          a.y += y * push * share;
          b.x -= x * push * (1 - share);
          b.y -= y * push * (1 - share);
        }
        a.x = Math.max(a.r, Math.min(width - a.r, a.x));
        a.y = Math.max(a.r, Math.min(height - a.r, a.y));
      }
    return circles;
  }

  return { analyse, bubbles, difference, findings, travel };
};
