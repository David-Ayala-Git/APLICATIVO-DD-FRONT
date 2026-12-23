import {
  DEFAULT_COVERAGE_ZONE,
  computeNextNapBoxName,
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

  describe('sanitizeCoverageZonesConfig & resolveNodeZoneId', () => {
    it('incluye la zona por defecto cuando la configuracion esta vacia', () => {
      const cfg = sanitizeCoverageZonesConfig(null);
      expect(cfg.zones).toHaveLength(1);
      expect(cfg.zones[0].id).toBe(DEFAULT_COVERAGE_ZONE.id);
      expect(resolveNodeZoneId('node-x', cfg)).toBe(DEFAULT_COVERAGE_ZONE.id);
    });

    it('conserva zonas validas y asigna nodos a su municipio', () => {
      const cfg = sanitizeCoverageZonesConfig({
        zones: [
          DEFAULT_COVERAGE_ZONE,
          { id: 'samaniego', name: 'Samaniego', department: 'Narino', latitude: 1.338, longitude: -77.596, zoom: 15 },
        ],
        nodeZones: { 'n-1': 'samaniego', 'n-2': 'inexistente' },
      });
      expect(cfg.zones).toHaveLength(2);
      expect(resolveNodeZoneId('n-1', cfg)).toBe('samaniego');
      expect(resolveNodeZoneId('n-2', cfg)).toBe(DEFAULT_COVERAGE_ZONE.id);
    });

    it('genera slugs unicos para municipios', () => {
      const existing = new Set(['samaniego']);
      expect(slugifyZoneId('Samaniego', existing)).toBe('samaniego-2');
      expect(slugifyZoneId('Tuquerres', existing)).toBe('tuquerres');
    });
  });
});
