import { planBeta } from '../js/core/planner.js';

const H = (id, u, v, role = 'hand', size = 0.12, depth = 0.06) => ({ id, u, v, role, size, depth, num: id });
const holds = [
  H(1, -0.2, 0.35, 'foot', 0.08, 0.04), H(2, 0.25, 0.5, 'foot', 0.08, 0.04), H(3, 0.0, 0.9, 'hand'), H(4, 0.4, 1.1, 'foot', 0.07),
  H(5, -0.15, 1.45, 'start'), H(6, 0.2, 1.4, 'start'),
  H(7, 0.35, 1.9), H(8, -0.1, 2.25), H(9, 0.3, 2.7), H(10, -0.2, 3.1), H(11, 0.15, 3.5),
  H(12, 0.0, 3.95, 'top', 0.18, 0.08),
];
for (const angle of [0, 20, 40, -8]) {
  const r = planBeta({ holds, wall: { angle }, climber: { height: 1.75, ape: 0 }, type: 'boulder', feetMode: 'route' });
  console.log(`angle ${angle}: ok=${r.ok} steps=${r.steps.length} stats=${JSON.stringify(r.stats)} smears=${r.usedSmears} ${r.message || ''}`);
  if (angle === 20) for (const s of r.steps) console.log('  ', s.index, s.limbShort || '--', s.title, '| d', s.difficulty, '| P', s.pose.P.map(v=>v.toFixed(2)).join(','));
}
// Persona baja
const r2 = planBeta({ holds, wall: { angle: 10 }, climber: { height: 1.55, ape: -3 }, type: 'boulder', feetMode: 'route' });
console.log('short climber', r2.ok, r2.steps.length, r2.stats, r2.message || '');
// pies libres
const r3 = planBeta({ holds, wall: { angle: 10 }, climber: { height: 1.75, ape: 0 }, type: 'boulder', feetMode: 'free' });
console.log('free feet', r3.ok, r3.steps.length, r3.stats);
// alternativa
const r1 = planBeta({ holds, wall: { angle: 10 }, climber: { height: 1.75, ape: 0 } });
const alt = planBeta({ holds, wall: { angle: 10 }, climber: { height: 1.75, ape: 0 }, previous: r1.steps.filter(s=>s.limb>=0).map(s=>({limb:s.limb,toId:s.toId})) });
console.log('alt', alt.ok, alt.steps.length, alt.steps.map(s=>s.limbShort+':'+s.toId).join(' '), '\n vs', r1.steps.map(s=>s.limbShort+':'+s.toId).join(' '));
// travesía
const trav = [H(1,-1.5,1.3,'start'),H(2,-1.2,1.2,'start'),H(3,-0.8,1.4),H(4,-0.4,1.3),H(5,0.0,1.5),H(6,0.4,1.35),H(7,0.8,1.45),H(8,1.2,1.4,'top'),
  H(20,-1.4,0.4,'foot',0.07),H(21,-1.0,0.5,'foot',0.07),H(22,-0.6,0.45,'foot',0.07),H(23,-0.2,0.5,'foot',0.07),H(24,0.2,0.4,'foot',0.07),H(25,0.6,0.5,'foot',0.07),H(26,1.0,0.45,'foot',0.07)];
const rt = planBeta({ holds: trav, wall: { angle: 0 }, climber: { height: 1.75, ape: 0 }, type: 'traverse' });
console.log('traverse', rt.ok, rt.steps.length, rt.stats, rt.message||'');
console.log(rt.steps.map(s=>s.limbShort+':'+s.toId).join(' '));
