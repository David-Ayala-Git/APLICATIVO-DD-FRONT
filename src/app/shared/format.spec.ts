import { buildPeriodOptions, periodLabel, shiftPeriod, toPeriod } from './format';

describe('period helpers', () => {
  it('desplaza periodos correctamente entre meses y cambios de ano', () => {
    expect(shiftPeriod('2026-12', -1)).toBe('2026-11');
    expect(shiftPeriod('2026-01', -1)).toBe('2025-12');
    expect(shiftPeriod('2026-12', 1)).toBe('2027-01');
  });

  it('extrae el periodo YYYY-MM desde fechas ISO validas', () => {
    expect(toPeriod('2026-12-15T15:30:00Z')).toBe('2026-12');
    expect(toPeriod(null)).toBeNull();
    expect(toPeriod('invalida')).toBeNull();
  });

  it('construye opciones incluyendo el mes actual aunque no tenga registros y meses historicos', () => {
    const opts = buildPeriodOptions(['2026-11', '2025-08'], '2026-12', 3);
    expect(opts).toEqual(['2026-12', '2026-11', '2026-10', '2025-08']);
  });

  it('formatea etiquetas de periodo en espanol', () => {
    expect(periodLabel('2026-12')).toBe('diciembre 2026');
    expect(periodLabel('2026-11')).toBe('noviembre 2026');
  });
});
