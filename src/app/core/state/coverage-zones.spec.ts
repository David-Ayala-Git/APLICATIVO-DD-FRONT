import {
  DEFAULT_COVERAGE_ZONE,
  buildFiberTubeGroups,
  computeNextMuflaName,
  computeNextNapBoxName,
  resolveFiberStrand,
  resolveNodeZoneId,
  sanitizeCoverageZonesConfig,
  slugifyZoneId,
} from './coverage-zones';

describe('coverage-zones', () => {
  describe('computeNextNapBoxName', () => {
    it('arranca en CAJA 001 cuando no hay cajas registradas', () => {
      expect(computeNextNapBoxName([])).toBe('CAJA 001');
    });

    it('incrementa segun el numero mas alto existente con prefijo CAJA 00X', () => {
      expect(computeNextNapBoxName([{ name: 'CAJA 001' }, { name: 'CAJA 002' }])).toBe('CAJA 003');
      expect(computeNextNapBoxName([{ name: 'CAJA 001' }, { name: 'CAJA 005 Centro' }])).toBe('CAJA 006');
    });

    it('respeta la cantidad de cajas previas aunque tengan otro formato de nombre', () => {
      expect(computeNextNapBoxName([{ name: 'NAP Parque' }, { name: 'NAP Norte' }])).toBe('CAJA 003');
    });
  });

  describe('computeNextMuflaName', () => {
    it('arranca en MUFLA 001 y crece incrementalmente', () => {
      expect(computeNextMuflaName([])).toBe('MUFLA 001');
      expect(computeNextMuflaName([{ name: 'MUFLA 001' }, { name: 'MUFLA 003 Troncal' }])).toBe('MUFLA 004');
    });
  });

  describe('buildFiberTubeGroups & resolveFiberStrand', () => {
    it('genera un solo tubo para 4, 6, 8 y 12 hilos siguiendo TIA-598', () => {
      const g4 = buildFiberTubeGroups(4);
      expect(g4).toHaveLength(1);
      expect(g4[0].strands).toHaveLength(4);
      expect(g4[0].strands.map((s) => s.strandColor.name)).toEqual(['Azul', 'Naranja', 'Verde', 'Cafe']);

      const g12 = buildFiberTubeGroups(12);
      expect(g12).toHaveLength(1);
      expect(g12[0].strands).toHaveLength(12);
      expect(g12[0].strands[11].strandColor.name).toBe('Aqua');
    });

    it('divide en tubos de 12 hilos para 24, 48 y 96 hilos', () => {
      expect(buildFiberTubeGroups(24)).toHaveLength(2);
      expect(buildFiberTubeGroups(48)).toHaveLength(4);
      const g96 = buildFiberTubeGroups(96);
      expect(g96).toHaveLength(8);
      expect(g96[7].strands[11].strandNumber).toBe(96);
    });

    it('resuelve correctamente color y tubo del hilo seleccionado', () => {
      const s14 = resolveFiberStrand(24, 14);
      expect(s14?.tubeNumber).toBe(2);
      expect(s14?.tubeColor.name).toBe('Naranja');
      expect(s14?.strandColor.name).toBe('Naranja');
      expect(resolveFiberStrand(4, 6)).toBeNull();
    });
  });

  describe('sanitizeCoverageZonesConfig & resolveNodeZoneId', () => {
    it('incluye la zona por defecto cuando la configuracion esta vacia', () => {
      const cfg = sanitizeCoverageZonesConfig(null);
      expect(cfg.zones).toHaveLength(1);
      expect(cfg.zones[0].id).toBe(DEFAULT_COVERAGE_ZONE.id);
      expect(resolveNodeZoneId('node-x', cfg)).toBe(DEFAULT_COVERAGE_ZONE.id);
    });

    it('conserva zonas validas, metadatos de muflas/cajas NAP y cantidad de hilos en trazados', () => {
      const cfg = sanitizeCoverageZonesConfig({
        zones: [
          DEFAULT_COVERAGE_ZONE,
          { id: 'samaniego', name: 'Samaniego', department: 'Narino', latitude: 1.338, longitude: -77.596, zoom: 15 },
        ],
        nodeZones: { 'n-1': 'samaniego', 'n-2': 'inexistente' },
        nodeMeta: {
          'm-1': { kind: 'MUFLA', fusionNotes: 'Hilo 1 Azul -> CAJA 001' },
          'a-1': { kind: 'ANTENNA' },
          'nap-1': { strandCount: 24, strandNumber: 14, fusionNotes: 'Derivacion a CAJA 002' },
        },
        linkMeta: {
          'l-1': { strands: 48 },
          'l-los': { kind: 'LINE_OF_SIGHT', notes: '5.8 GHz · 1.2 km' },
          'l-bad': { strands: 999 as never },
        },
      });
      expect(cfg.zones).toHaveLength(2);
      expect(resolveNodeZoneId('n-1', cfg)).toBe('samaniego');
      expect(resolveNodeZoneId('n-2', cfg)).toBe(DEFAULT_COVERAGE_ZONE.id);
      expect(cfg.nodeMeta['m-1']).toEqual({ kind: 'MUFLA', fusionNotes: 'Hilo 1 Azul -> CAJA 001' });
      expect(cfg.nodeMeta['a-1']).toEqual({ kind: 'ANTENNA' });
      expect(cfg.nodeMeta['nap-1']).toEqual({
        strandCount: 24,
        strandNumber: 14,
        fusionNotes: 'Derivacion a CAJA 002',
      });
      expect(cfg.linkMeta['l-1']).toEqual({ strands: 48 });
      expect(cfg.linkMeta['l-los']).toEqual({ kind: 'LINE_OF_SIGHT', notes: '5.8 GHz · 1.2 km' });
      expect(cfg.linkMeta['l-bad']).toBeUndefined();
    });

    it('genera slugs unicos para municipios', () => {
      const existing = new Set(['samaniego']);
      expect(slugifyZoneId('Samaniego', existing)).toBe('samaniego-2');
      expect(slugifyZoneId('Tuquerres', existing)).toBe('tuquerres');
    });
  });
});
