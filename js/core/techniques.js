// Clasificación de técnicas y textos del beta.
// A partir de los estados, las posturas y el tipo de transición deduce qué técnica se usa en cada paso
// (salto, lanzamiento, pies fuera, campus, cruce, junta manos, reajuste, lateral, invertido, gastón,
// bloqueo, puerta, pie alto, talón, punta, rodilla adentro, bandera, adherencia, oposición, mantle…)
// y genera el título y la explicación en español. También devuelve los "estilos" de cada extremidad
// para que la animación coloque talones, rodillas y banderas.

import { dist, sub, dot } from './vec.js';

export const LIMB_NAMES = ['Mano izquierda', 'Mano derecha', 'Pie izquierdo', 'Pie derecho'];
export const LIMB_SHORT = ['MI', 'MD', 'PI', 'PD'];

export const TIPS = {
  'salida': 'Brazos estirados, cadera cerca de la pared y mirada en el primer movimiento.',
  'salida sentado': 'Salida sentado: culo en la colchoneta, pies en la pared y despega tirando suave sin dar tirón.',
  'salida saltando': 'La salida está alta: salta desde la colchoneta y agarra las presas de salida a la vez, con los brazos semiflexionados para absorber.',
  'despegue': 'Ya estás en la pared: desde aquí no puedes volver a apoyarte en el suelo.',
  'dinámico': 'Carga las piernas, empuja explosivo con la cadera hacia la pared y atrapa la presa en el punto muerto, cuando el cuerpo deja de subir.',
  'salto': 'Dino: flexiona, balancea la cadera hacia la pared, empuja con las dos piernas y suelta las dos manos a la vez. Atrapa con los brazos semiflexionados.',
  'pies fuera': 'Los pies se van a soltar: aprieta el abdomen al agarrar para frenar el péndulo y vuelve a poner los pies cuanto antes.',
  'campus': 'Sin pies: tira con los brazos, bloquea fuerte y mantén el core tenso para no balancearte.',
  'cruce': 'Pasa la mano por encima del otro brazo y gira la cadera hacia la pared para ganar alcance.',
  'junta manos': 'Deja sitio en la presa para la otra mano y cambia el peso con calma.',
  'reajuste': 'Reajuste: suelta y vuelve a coger más arriba con la misma mano aprovechando el impulso.',
  'lateral': 'Agarre en lateral: tira hacia el centro del cuerpo y aleja la cadera del lado contrario (oposición).',
  'invertido': 'Agarre invertido: palma hacia arriba, tira hacia ti y sube los pies para cargar la presa.',
  'gastón': 'Gastón: empuja la presa hacia fuera con el codo abierto y el pulgar hacia abajo.',
  'bloqueo': 'Bloqueo: el brazo de apoyo queda muy flexionado; acerca el pecho a la presa antes de soltar.',
  'puerta': 'Riesgo de puerta: el cuerpo tenderá a girar. Haz bandera con el pie libre o mete la rodilla para estabilizarte.',
  'pie alto': 'Sube el pie, mete la rodilla y transfiere la cadera encima del pie antes de empujar.',
  'talón': 'Talón: apoya el talón encima de la presa y tira con el isquio para acercar la cadera a la pared.',
  'punta': 'Punta: engancha el empeine contra la presa y tensa la pierna para que el cuerpo no se descuelgue.',
  'rodilla': 'Rodilla adentro: gira la rodilla hacia abajo y mete la cadera contra la pared para alargar el brazo del mismo lado.',
  'bandera': 'Bandera: deja la pierna libre estirada como contrapeso para no abrir puerta.',
  'adherencia': 'Apoya la punta del gato contra la pared, talón bajo y peso encima del pie.',
  'cambio de pie': 'Deja sitio en la presa y cambia de pie con precisión (puedes hacer un salto de pie).',
  'oposición': 'Oposición: empuja con los pies hacia fuera en direcciones contrarias para sostenerte.',
  'recupera pies': 'Vuelve a poner los pies después del salto, primero el que tengas más cerca.',
  'mantle': 'Mantle: empuja con las palmas hacia abajo, sube un pie a la altura de las manos y ponte de pie encima.',
  'top': 'Junta las dos manos en la presa final y mantén el control 2-3 segundos.',
};

const GENERIC_HAND = [
  'Mantén el brazo de apoyo estirado y la cadera pegada a la pared.',
  'Empuja con las piernas antes de soltar: el movimiento nace en los pies.',
  'Gira un poco la cadera hacia la mano que se mueve para ganar alcance.',
  'Mira la presa antes de soltar y agárrala con decisión.',
];
const GENERIC_FOOT = [
  'Coloca la punta del gato mirando el pie hasta apoyarlo bien.',
  'Apoya con la punta y deja el talón relajado.',
  'Recoloca el pie sin arrastrarlo, en silencio y con precisión.',
];

function direction(du, dv) {
  const d = Math.hypot(du, dv);
  if (d < 0.06) return 'en el sitio';
  const ang = (Math.atan2(dv, du) * 180) / Math.PI;
  const names = ['a la derecha', 'arriba a la derecha', 'arriba', 'arriba a la izquierda', 'a la izquierda', 'abajo a la izquierda', 'abajo', 'abajo a la derecha'];
  return names[Math.round(((ang + 360) % 360) / 45) % 8];
}

function label(sp, topSet) {
  if (!sp) return 'el aire';
  if (sp.ground) return 'la colchoneta';
  if (sp.smear) return 'adherencia';
  if (topSet.has(sp.i)) return 'el TOP';
  return `la presa ${sp.hold.num ?? '?'}`;
}
const al = (txt) => txt.replace(/\ba el\b/g, 'al').replace(/\bde el\b/g, 'del');

/** Estilo de cada extremidad en un estado (para textos y animación). */
export function limbStyles(ctx, st, pose, nextMove) {
  const { spots, dims, angle } = ctx;
  const P = pose.P, up = pose.up, right = pose.right;
  const hand = [0, 1].map((l) => {
    const si = st[l];
    if (si < 0) return 'free';
    const c = spots[si].center;
    const v = sub(c, pose.shoulders ? pose.shoulders[l] : P);
    const dy = dot(v, up);
    const dx = dot(v, right) * (l === 0 ? -1 : 1); // + hacia fuera del cuerpo
    const sw = dims.shoulderW;
    if (dy < -0.14 && dy > -(dims.torso + 0.12) && dx < sw * 0.45 && dx > -sw * 1.2) return 'under';
    if (dx > sw * 0.6 && dy < 0.32 && dy > -0.5) return 'side';
    if (dx < -sw * 0.75 && dy < 0.2 && dy > -0.45) return 'side';
    if (dx > -sw * 0.75 && dx < -sw * 0.15 && dy > -0.4 && dy < 0.02) return 'gaston';
    return 'over';
  });
  const foot = [2, 3].map((l) => {
    const si = st[l];
    const side = l === 2 ? -1 : 1;
    if (si < 0) {
      const other = st[5 - l];
      if (other < 0 || st[0] < 0) return 'free';
      const supportSide = Math.sign(spots[other].center[0] - P[0]);
      return supportSide === side ? 'flagBack' : 'flagOut';
    }
    const sp = spots[si];
    if (sp.ground) return 'ground';
    if (sp.smear) return 'smear';
    const c = sp.center;
    const dyRel = c[1] - P[1];
    const du = c[0] - P[0];
    const lateral = du * side;
    if (angle >= 30 && dyRel > 0.05 && Math.abs(du) < 0.35) return 'toehook';
    if (angle >= 10 && dyRel > 0.08 && Math.abs(du) > 0.25 && sp.size >= 0.07) return 'heel';
    if (dyRel > -0.38 && dyRel < -0.05 && lateral > 0.18 && angle >= -5 && nextMove && nextMove.limb === l - 2 && (nextMove.kind === 'static' || nextMove.kind === 'deadpoint')) return 'dropknee';
    return 'toe';
  });
  let twist = 0;
  if (foot[0] === 'dropknee') twist -= 0.38;
  if (foot[1] === 'dropknee') twist += 0.38;
  return { hand, foot, twist };
}

function rate(pose, kind, cut) {
  const ext = Math.max(pose.ext?.[0] || 0, pose.ext?.[1] || 0);
  let s = pose.strain + Math.max(0, ext - 0.9) * 8;
  let r = Math.round(1 + s * 2.2);
  if (kind === 'deadpoint') r += 1;
  if (kind === 'dyno' || kind === 'jumpstart') r += 2;
  if (kind === 'campus') r += 2;
  if (cut) r += 1;
  return Math.max(1, Math.min(5, r));
}

/**
 * Genera la descripción completa del paso idx.
 * ctx: {spots, dims, wall, topSet, type, angle, PAD_H, startKind}
 */
export function describeStep(ctx, chain, idx, poses) {
  const { spots, dims, topSet, angle } = ctx;
  const n = chain[idx], prev = chain[idx - 1];
  const pose = poses[idx], prevPose = poses[idx - 1];
  const st = n.s;
  const nextMove = chain[idx + 1]?.move || null;
  const styles = limbStyles(ctx, st, pose, nextMove);
  const base = {
    index: idx,
    state: st.slice(),
    contactsIds: st.map((i) => (i >= 0 ? spots[i].id : null)),
    pose: { P: pose.P, up: pose.up, right: pose.right, ext: pose.ext, shoulders: pose.shoulders },
    strain: pose.strain,
    handStyle: styles.hand,
    footStyle: styles.foot,
    twist: styles.twist,
  };
  const tags = [];
  const finish = (o) => {
    const t = { ...base, ...o };
    t.title = al(t.title);
    t.detail = al(t.detail);
    t.tags = [...new Set(tags)];
    t.dynamic = ['deadpoint', 'dyno', 'jumpstart'].includes(t.kind);
    return t;
  };

  // ---------- paso inicial ----------
  if (!n.move) {
    if (st[0] < 0) {
      tags.push('salida', 'salida saltando');
      return finish({
        limb: -1, kind: 'start', moved: [], title: 'Preparado para la salida saltando',
        detail: `De pie en la colchoneta bajo las presas de salida. ${TIPS['salida saltando']}`, difficulty: 3,
      });
    }
    tags.push('salida');
    const lh = spots[st[0]], rh = spots[st[1]];
    const handsTxt = st[0] === st[1] ? `ambas manos en ${label(lh, topSet)}` : `mano izquierda en ${label(lh, topSet)} y mano derecha en ${label(rh, topSet)}`;
    let feetTxt, title = 'Posición de salida';
    if (spots[st[2]]?.ground || spots[st[3]]?.ground) {
      const hipRel = pose.P[1] - ctx.PAD_H;
      if (hipRel < 0.32) { tags.push('salida sentado'); title = 'Salida sentado'; feetTxt = 'sentado en la colchoneta'; }
      else if (hipRel < 0.62) feetTxt = 'agachado en la colchoneta con los brazos estirados';
      else feetTxt = 'de pie en la colchoneta';
    } else if (st[2] < 0 && st[3] < 0) feetTxt = 'sin pies (salida colgado)';
    else if (st[2] === st[3]) feetTxt = `ambos pies en ${label(spots[st[2]], topSet)}`;
    else feetTxt = `pie izquierdo en ${st[2] >= 0 ? label(spots[st[2]], topSet) : 'el aire'} y pie derecho en ${st[3] >= 0 ? label(spots[st[3]], topSet) : 'el aire'}`;
    return finish({
      limb: -1, kind: 'start', moved: [], title,
      detail: `Coloca ${handsTxt}, ${feetTxt}. ${tags.includes('salida sentado') ? TIPS['salida sentado'] : TIPS.salida}`,
      difficulty: rate(pose, 'start'),
    });
  }

  const m = n.move;
  const kind = m.kind;
  const ps = prev.s;
  const mvDistOf = (a, b) => Math.round(dist(a, b) * 100);
  let title, detail, limb = m.limb, distance = 0, to2 = -1;
  const tipsFor = () => tags.filter((t) => TIPS[t] && t !== 'salida').slice(0, 2).map((t) => TIPS[t]).join(' ');

  if (kind === 'jumpstart') {
    tags.push('salida saltando', 'salto');
    if (st[2] < 0 && st[3] < 0) tags.push('pies fuera');
    limb = -2;
    distance = mvDistOf(prevPose.P, pose.P);
    title = 'Salto a la salida';
    detail = `Salta desde la colchoneta y agarra ${st[0] === st[1] ? label(spots[st[0]], topSet) : `${label(spots[st[0]], topSet)} y ${label(spots[st[1]], topSet)}`}${st[2] >= 0 || st[3] >= 0 ? ', y lleva los pies directamente a la pared' : ''}. ${tipsFor()}`;
    return finish({ limb, kind, moved: m.moved, cut: st[2] < 0 && st[3] < 0, title, detail, distance, to: st[0], to2: st[1], toId: spots[st[0]].id, limbShort: 'MM', limbName: 'Ambas manos', difficulty: 4 });
  }

  if (kind === 'dyno') {
    tags.push('salto');
    if (m.cut) tags.push('pies fuera');
    const A = spots[st[0]], B = spots[st[1]];
    if (topSet.has(A.i) && topSet.has(B.i)) tags.push('top');
    const fromMid = [(spots[ps[0]].center[0] + spots[ps[1]].center[0]) / 2, (spots[ps[0]].center[1] + spots[ps[1]].center[1]) / 2, (spots[ps[0]].center[2] + spots[ps[1]].center[2]) / 2];
    const toMid = [(A.center[0] + B.center[0]) / 2, (A.center[1] + B.center[1]) / 2, (A.center[2] + B.center[2]) / 2];
    distance = mvDistOf(fromMid, toMid);
    title = st[0] === st[1] ? `Salto (dino) a ${label(A, topSet)}` : `Salto (dino): manos a ${label(A, topSet)} y ${label(B, topSet)}`;
    detail = `Salto ${direction(toMid[0] - fromMid[0], toMid[1] - fromMid[1])} de ${distance} cm con las dos manos a la vez. ${tipsFor()}`;
    return finish({ limb: -2, kind, moved: m.moved, cut: m.cut, title, detail, distance, to: st[0], to2: st[1], toId: A.id, limbShort: 'MM', limbName: 'Ambas manos', difficulty: rate(pose, kind, m.cut) });
  }

  const L = LIMB_NAMES[limb];
  const to = m.to >= 0 ? spots[m.to] : null;
  const from = m.from >= 0 ? spots[m.from] : null;
  const fromC = from ? from.center : prevPose.P;
  const toC = to ? to.center : pose.P;
  const du = toC[0] - fromC[0], dv = toC[1] - fromC[1];
  distance = mvDistOf(fromC, toC);
  const dirTxt = direction(du, dv);
  const isTop = to && topSet.has(to.i);

  if (limb < 2) {
    const other = st[1 - limb];
    const match = m.to === other;
    const crossed = spots[st[0]].u > spots[st[1]].u + 0.08 && !(spots[ps[0]].u > spots[ps[1]].u + 0.08);
    const bump = prev.move && prev.move.limb === limb && prev.move.kind !== 'dyno' && prev.move.kind !== 'jumpstart';
    if (kind === 'deadpoint') tags.push('dinámico');
    if (kind === 'campus') tags.push('campus');
    if (m.cut) tags.push('pies fuera');
    if (crossed) tags.push('cruce');
    if (match) tags.push(isTop ? 'top' : 'junta manos');
    if (bump && !match) tags.push('reajuste');
    if (isTop && !match) tags.push('top');
    const hs = styles.hand[limb];
    if (!match && hs === 'side') tags.push('lateral');
    if (!match && hs === 'under') tags.push('invertido');
    if (!match && hs === 'gaston') tags.push('gastón');
    if (kind === 'static' && (pose.ext?.[1 - limb] ?? 1) < 0.52) tags.push('bloqueo');
    // puerta: todos los apoyos restantes al mismo lado de la cadera
    const support = [st[1 - limb], st[2], st[3]].filter((i) => i >= 0 && !spots[i].ground).map((i) => spots[i].center[0] - pose.P[0]);
    const flagged = styles.foot.some((f) => f === 'flagOut' || f === 'flagBack');
    if (!match && support.length >= 2 && !flagged && (support.every((x) => x > 0.07) || support.every((x) => x < -0.07))) tags.push('puerta');
    if (Math.max(...[st[0], st[1]].map((i) => spots[i].center[1])) < pose.P[1] + 0.05) tags.push('mantle');

    if (match) title = isTop ? 'Junta manos en el TOP' : `Junta manos en ${label(to, topSet)}`;
    else if (kind === 'campus') title = `Campus: ${L.toLowerCase()} a ${label(to, topSet)}`;
    else if (kind === 'deadpoint') title = `Lanzamiento: ${L.toLowerCase()} a ${label(to, topSet)}${m.cut ? ' (pies fuera)' : ''}`;
    else if (crossed) title = `Cruce: ${L.toLowerCase()} a ${label(to, topSet)}`;
    else if (bump) title = `Reajuste: ${L.toLowerCase()} a ${label(to, topSet)}`;
    else title = `${L} a ${label(to, topSet)}`;

    if (match && isTop) detail = `¡Bloque encadenado! ${TIPS.top}`;
    else {
      const first = `${match ? 'Junta' : 'Mano'} ${dirTxt} (${distance} cm).`;
      const tips = tipsFor();
      detail = `${first} ${tips || GENERIC_HAND[idx % GENERIC_HAND.length]}`;
      if (angle >= 20 && !tips && idx % 3 === 1) detail += ' En desplome, aprieta el core para que no se te escapen los pies.';
    }
  } else {
    const otherFoot = st[5 - limb];
    const fs = styles.foot[limb - 2];
    const leftGround = from && from.ground && !(st[2] >= 0 && spots[st[2]].ground) && !(st[3] >= 0 && spots[st[3]].ground);
    if (leftGround) tags.push('despegue');
    if (ps[2] < 0 && ps[3] < 0 && st[0] >= 0 && ps[0] >= 0) tags.push('recupera pies');
    if (m.to === -1) {
      tags.push('bandera');
      const back = fs === 'flagBack';
      title = `Bandera ${back ? 'por detrás' : 'hacia fuera'} con el ${L.toLowerCase()}`;
      detail = `Despega el pie y ${back ? 'cruza la pierna por detrás de la otra' : 'estira la pierna hacia fuera'} como contrapeso. ${TIPS.bandera}`;
    } else if (to.smear) {
      tags.push('adherencia');
      title = `${L} en adherencia`;
      detail = `Pie ${dirTxt} (${distance} cm). ${TIPS.adherencia}`;
    } else {
      if (fs === 'heel') tags.push('talón');
      else if (fs === 'toehook') tags.push('punta');
      else if (fs === 'dropknee') tags.push('rodilla');
      const high = to.center[1] > pose.P[1] - 0.15 && fs === 'toe';
      if (high) tags.push('pie alto');
      if (m.to === otherFoot) tags.push('cambio de pie');
      if (st[2] >= 0 && st[3] >= 0 && !spots[st[2]].ground && !spots[st[3]].ground && Math.abs(spots[st[2]].center[0] - spots[st[3]].center[0]) > 0.55 * dims.H) tags.push('oposición');
      if (leftGround) title = `Despega: ${L.toLowerCase()} a ${label(to, topSet)}`;
      else if (fs === 'heel') title = `Talón: ${L.toLowerCase()} en ${label(to, topSet)}`;
      else if (fs === 'toehook') title = `Punta: ${L.toLowerCase()} en ${label(to, topSet)}`;
      else if (fs === 'dropknee') title = `Rodilla adentro: ${L.toLowerCase()} a ${label(to, topSet)}`;
      else if (m.to === otherFoot) title = `Junta pies en ${label(to, topSet)}`;
      else if (high) title = `Pie alto: ${L.toLowerCase()} a ${label(to, topSet)}`;
      else title = `${L} a ${label(to, topSet)}`;
      const tips = tipsFor();
      detail = `Pie ${dirTxt} (${distance} cm). ${tips || GENERIC_FOOT[idx % GENERIC_FOOT.length]}`;
    }
  }

  return finish({
    limb, kind, moved: m.moved, cut: !!m.cut,
    limbName: L, limbShort: LIMB_SHORT[limb],
    from: m.from, to: m.to, to2, toId: to ? to.id : null,
    title, detail, distance,
    difficulty: rate(pose, kind, m.cut),
  });
}
