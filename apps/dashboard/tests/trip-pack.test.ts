import { describe, expect, it } from 'vitest';
import { deriveTrip, type TripInput } from '@shared/trip.ts';
import { awayCloset, bagPieces, homeCloset, packNeeds, packProposal, returnPlan, seasonOf, usable, PACK_DEFAULTS } from '@shared/trip-pack.ts';
import type { Closet, Garment } from '@shared/wardrobe.ts';

const closets: Closet[] = [
  { id: 'ch', slug: 'suiza', name: 'Suiza', country: 'CH', note: '', sort_order: 10, status: 'active' },
  { id: 'es', slug: 'espana', name: 'España', country: 'ES', note: '', sort_order: 20, status: 'active' },
];
let n = 0;
const g = (category: string, closet: string, extra: Partial<Garment> = {}): Garment => ({
  id: `g${++n}`, name: `${category} ${n}`, category, subtype: '', colors: [], pattern: null, material: '', fit: null, size: '', quantity: 1, brand: '',
  store: '', price: null, currency: 'CHF', purchased_on: null, status: 'active', seasons: [], formality: 2, warmth: null, care_program: null, care_dry: null,
  care_iron: null, care_note: '', notes: '', closet_id: closet, worn: false, worn_at: null, analysis: null, analysis_at: null, analysis_by: null,
  created_at: '', updated_at: '', ...extra,
});

const trip = (over: Partial<TripInput> = {}) => deriveTrip({
  kind: 'espana', date_from: '2027-01-03', date_to: '2027-01-10', leave_time: '09:00', return_leave_time: '11:30', return_home_time: '18:30',
  gym: 'la_zona', gym_opens: '07:00', commute_min: 15, ...over,
});

describe('necesidades de la maleta', () => {
  it('viaje largo con lavadora: topes de camisetas y ropa interior; una equipación por sesión', () => {
    const p = trip();
    const lines = Object.fromEntries(packNeeds(p, PACK_DEFAULTS).map((l) => [l.key, l.need]));
    expect(p.nights).toBe(7);
    expect(lines).toMatchObject({ underwear: 6, socks: 6, tops: 4, bottoms: 3, layer: 2, outer: 1, shoes: 1 });
    expect(p.days.filter((d) => d.gym)).toHaveLength(7);
    expect(lines.gym).toBe(6); // 4-10 ene con gimnasio allí: el domingo es descanso
  });

  it('fin de semana sin lavadora: una por noche', () => {
    const p = trip({ date_from: '2027-01-22', date_to: '2027-01-24', return_leave_time: '11:00', return_home_time: '15:00' });
    const lines = Object.fromEntries(packNeeds(p, { washer: false, cap: 14 }).map((l) => [l.key, l.need]));
    expect(lines).toMatchObject({ underwear: 3, socks: 3, tops: 2, bottoms: 2, gym: 1 }); // sábado sí, domingo es descanso
  });

  it('sin gimnasio allí no hay ropa de gimnasio, y en verano no hay capa de abrigo', () => {
    const p = trip({ gym: null, date_from: '2027-07-09', date_to: '2027-07-12', return_home_time: '20:00' });
    const lines = Object.fromEntries(packNeeds(p, PACK_DEFAULTS).map((l) => [l.key, l.need]));
    expect(lines.gym).toBe(0);
    expect(lines.layer).toBe(0);
    expect(seasonOf('2027-07-09')).toBe('verano');
    expect(seasonOf('2027-12-24')).toBe('invierno');
  });

  it('lo que ya hay limpio en España se descuenta; lo usado no cuenta', () => {
    const supply = [g('camiseta', 'es'), g('camiseta', 'es'), g('camiseta', 'es', { worn: true }), g('calcetines', 'es', { quantity: 5 })];
    const clean = usable(supply, 'es');
    expect(clean).toHaveLength(3);
    const l = Object.fromEntries(packNeeds(trip(), PACK_DEFAULTS, clean).map((x) => [x.key, x]));
    expect(l.tops).toMatchObject({ have: 2, gap: 2 });
    expect(l.socks).toMatchObject({ have: 5, gap: 1 });
  });

  it('encuentra los armarios por país o por nombre', () => {
    expect(homeCloset(closets)?.id).toBe('ch');
    expect(awayCloset(closets)?.id).toBe('es');
    expect(awayCloset([{ ...closets[1], country: null }])?.id).toBe('es');
    expect(awayCloset([{ ...closets[1], status: 'archived' }])).toBeNull();
  });
});

describe('propuesta de qué llevar', () => {
  const home = () => [
    ...Array.from({ length: 6 }, () => g('camiseta', 'ch')),
    g('camiseta', 'ch', { seasons: ['verano'], name: 'camiseta de verano' }),
    g('pantalon', 'ch'), g('pantalon', 'ch'), g('vaquero', 'ch'),
    g('jersey', 'ch', { seasons: ['invierno'] }), g('sudadera', 'ch'),
    g('calcetines', 'ch', { quantity: 7 }), g('interior', 'ch', { quantity: 7 }),
    ...Array.from({ length: 8 }, () => g('deporte', 'ch')),
    g('abrigo', 'ch', { seasons: ['invierno'], warmth: 5 }), g('chaqueta', 'ch', { seasons: ['primavera'], warmth: 2 }),
    g('calzado', 'ch'),
  ];

  it('cubre lo que falta, prefiere la estación y no cuenta lo que llevas puesto', () => {
    const p = trip();
    const needs = packNeeds(p, { washer: true, cap: 99 });
    const out = packProposal(needs, usable(home(), 'ch'), 'invierno', { washer: true, cap: 99 });
    const byKey = (k: string) => out.picks.filter((x) => x.key === k);
    expect(byKey('tops')).toHaveLength(4);
    expect(byKey('tops').some((x) => x.garment.name === 'camiseta de verano')).toBe(false); // otras 6 son de cualquier estación
    expect(byKey('underwear')).toHaveLength(1); // un lote de 7 cubre 6
    expect(byKey('gym')).toHaveLength(6);
    expect(byKey('outer').map((x) => x.garment.category)).toEqual(['abrigo']); // invierno: el más abrigado
    expect(out.missing).toEqual([]);
    expect(out.pieces).toBe(out.picks.filter((x) => x.key !== 'outer' && x.key !== 'shoes').length);
    expect(out.over).toBe(0);
  });

  it('con tope de mochila: marca como «no cabe» lo último y dice cuántas piezas sobran', () => {
    const p = trip();
    const out = packProposal(packNeeds(p, PACK_DEFAULTS), usable(home(), 'ch'), 'invierno', PACK_DEFAULTS);
    expect(out.pieces).toBe(14);
    expect(out.over).toBeGreaterThan(0);
    const unfit = out.picks.filter((x) => !x.fits);
    expect(unfit.length).toBe(out.over);
    // La ropa interior y los calcetines van primero: siempre caben.
    expect(out.picks.filter((x) => (x.key === 'underwear' || x.key === 'socks') && !x.fits)).toEqual([]);
    expect(bagPieces(out.picks.filter((x) => x.fits).map((x) => x.key))).toBe(14);
  });

  it('si casa no tiene suficiente, lo dice en vez de inventar', () => {
    const out = packProposal(packNeeds(trip(), PACK_DEFAULTS), usable([g('camiseta', 'ch')], 'ch'), 'invierno', PACK_DEFAULTS);
    expect(out.missing.find((m) => m.key === 'tops')).toMatchObject({ count: 3 });
    expect(out.missing.map((m) => m.key)).toContain('gym');
  });

  it('el armario vacío da solo la lista de necesidades', () => {
    const needs = packNeeds(trip(), PACK_DEFAULTS);
    const out = packProposal(needs, [], 'invierno', PACK_DEFAULTS);
    expect(out.picks).toEqual([]);
    expect(out.missing.reduce((a, m) => a + m.count, 0)).toBe(needs.reduce((a, l) => a + l.gap, 0));
  });
});

describe('vuelta', () => {
  it('lo que se queda en España no regresa', () => {
    expect(returnPlan(['a', 'b', 'c'], ['b', 'x'])).toEqual({ back: ['a', 'c'], keep: ['b'] });
  });
});
