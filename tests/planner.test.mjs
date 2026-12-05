// Tests del planificador de beta (node tests/planner.test.mjs)
import { planBeta } from '../js/core/planner.js';

let failures = 0;
const H = (id, u, v, role = 'hand', size = 0.12, depth = 0.06) => ({ id, u, v, role, size, depth, num: id });
const show = (name, r, extra = '') => {
  const seq = r.steps.map((s) => `${s.limbShort || '--'}:${s.kind}${s.tags.length ? '[' + s.tags.join('|') + ']' : ''}`).join(' ');
  console.log(`\n▶ ${name}: ok=${r.ok} pasos=${r.steps.length} ${JSON.stringify(r.stats)} ${extra}\n   ${seq}`);
};
const expect = (cond, msg) => { if (!cond) { failures++; console.log('   ✗ ' + msg); } else console.log('   ✓ ' + msg); };
const tagged = (r, t) => r.steps.some((s) => s.tags.includes(t));
const kinds = (r, k) => r.steps.some((s) => s.kind === k);

const route = [
  H(1, -0.42, 0.32, 'foot', 0.075, 0.04), H(2, 0.18, 0.42, 'foot', 0.07, 0.04), H(3, -0.12, 0.78, 'foot', 0.065), H(4, 0.44, 0.92, 'foot', 0.075),
  H(5, -0.34, 1.36, 'start', 0.15), H(6, 0.06, 1.3, 'start', 0.14),
  H(7, 0.42, 1.74, 'hand', 0.13), H(8, -0.26, 2.06, 'hand', 0.16), H(9, 0.26, 2.42, 'hand', 0.12),
  H(10, -0.18, 2.8, 'hand', 0.15), H(11, 0.34, 3.14, 'hand', 0.13), H(12, -0.06, 3.52, 'hand', 0.16), H(13, 0.18, 3.98, 'top', 0.21),
];
for (const angle of [0, 15, 35, -8]) {
  const r = planBeta({ holds: route, wall: { angle }, climber: { height: 1.75, ape: 2 } });
  show(`bloque ${angle}°`, r);
  expect(r.ok, 'llega al top');
  expect(r.steps[0].tags.includes('salida') && r.startKind === 'ground', 'sale desde la colchoneta');
  expect(tagged(r, 'despegue'), 'marca el despegue del suelo');
}

// salida saltando
const high = route.map((h) => ({ ...h, v: h.v + (h.role === 'foot' ? 0.9 : 1.1) }));
let r = planBeta({ holds: high, wall: { angle: 10 }, climber: { height: 1.65, ape: 0 } });
show('salida alta', r, r.startKind);
expect(r.startKind === 'jump' && kinds(r, 'jumpstart'), 'salida saltando');

// hueco grande → dino o lanzamiento
const gap = [H(1, -0.2, 0.4, 'foot', 0.08), H(2, 0.25, 0.5, 'foot', 0.08), H(3, -0.15, 1.35, 'start', 0.15), H(4, 0.2, 1.35, 'start', 0.15),
  H(5, -0.1, 0.95, 'foot', 0.07), H(6, 0.3, 1.0, 'foot', 0.07), H(7, 0.0, 2.75, 'top', 0.25)];
for (const style of ['estatico', 'natural', 'dinamico']) {
  r = planBeta({ holds: gap, wall: { angle: 10 }, climber: { height: 1.75, ape: 0 }, level: 'avanzado', style });
  show(`hueco (${style})`, r);
  expect(r.ok && (kinds(r, 'dyno') || kinds(r, 'deadpoint')), 'usa movimiento dinámico');
}
r = planBeta({ holds: gap, wall: { angle: 10 }, climber: { height: 1.75, ape: 0 }, level: 'avanzado', style: 'dinamico' });
expect(kinds(r, 'dyno'), 'estilo dinámico → salto con dos manos');

// desplome sin pies → pies fuera / campus
const roof = [H(1, -0.2, 1.3, 'start', 0.15), H(2, 0.2, 1.3, 'start', 0.15), H(3, 0.0, 0.5, 'foot', 0.08),
  H(4, -0.2, 1.95, 'hand', 0.15), H(5, 0.25, 2.5, 'hand', 0.15), H(6, -0.15, 3.05, 'hand', 0.15), H(7, 0.15, 3.6, 'top', 0.2)];
r = planBeta({ holds: roof, wall: { angle: 45 }, climber: { height: 1.75, ape: 0 }, level: 'avanzado', style: 'natural' });
show('desplome 45° sin pies arriba', r);
expect(r.ok, 'resuelto en desplome');
expect(tagged(r, 'campus') || tagged(r, 'pies fuera') || tagged(r, 'punta') || tagged(r, 'talón'), 'usa técnica de desplome (campus/pies fuera/talón/punta)');

// talón: presa de pie lateral a la altura de la cadera
const heel = [H(1, -0.2, 0.45, 'foot', 0.08), H(2, 0.2, 0.45, 'foot', 0.08), H(3, -0.2, 1.4, 'start', 0.15), H(4, 0.15, 1.4, 'start', 0.15),
  H(5, 0.75, 1.15, 'hand', 0.16), H(6, 0.55, 1.95, 'hand', 0.14), H(7, 0.9, 2.4, 'hand', 0.15), H(8, 0.6, 2.9, 'top', 0.2)];
r = planBeta({ holds: heel, wall: { angle: 25 }, climber: { height: 1.75, ape: 0 } });
show('lateral con talón', r);
expect(r.ok, 'resuelto');

// nivel iniciación no hace dinos
r = planBeta({ holds: route, wall: { angle: 15 }, climber: { height: 1.75 }, level: 'iniciacion' });
show('iniciación', r);
expect(!kinds(r, 'dyno'), 'sin dinos en iniciación');

// pies libres
r = planBeta({ holds: route, wall: { angle: 10 }, climber: { height: 1.75 }, feetMode: 'free' });
show('pies libres', r);
expect(r.ok, 'pies libres resuelto');

// travesía
const trav = [H(1, -1.5, 1.3, 'start'), H(2, -1.2, 1.2, 'start'), H(3, -0.8, 1.4), H(4, -0.4, 1.3), H(5, 0.0, 1.5), H(6, 0.4, 1.35), H(7, 0.8, 1.45), H(8, 1.2, 1.4, 'top'),
  H(20, -1.4, 0.4, 'foot', 0.07), H(21, -1.0, 0.5, 'foot', 0.07), H(22, -0.6, 0.45, 'foot', 0.07), H(23, -0.2, 0.5, 'foot', 0.07), H(24, 0.2, 0.4, 'foot', 0.07), H(25, 0.6, 0.5, 'foot', 0.07), H(26, 1.0, 0.45, 'foot', 0.07)];
r = planBeta({ holds: trav, wall: { angle: 0 }, climber: { height: 1.75 }, type: 'traverse' });
show('travesía', r);
expect(r.ok, 'travesía resuelta');

// medidas personalizadas (brazos largos)
r = planBeta({ holds: route, wall: { angle: 15 }, climber: { height: 1.75, measured: { upper: 0.34, fore: 0.27, hand: 0.2, shoulderW: 0.38 } } });
show('avatar brazos largos', r, `ape=${r.dims.ape}`);
expect(r.ok && r.dims.custom && r.dims.ape > 5, 'usa medidas del avatar');

console.log(failures ? `\n${failures} fallo(s)` : '\nTodo OK');
process.exitCode = failures ? 1 : 0;
