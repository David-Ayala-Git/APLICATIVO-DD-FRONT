import { describe, expect, it } from 'vitest';

import {
  expandPermissionsForEditor,
  hasActionPermission,
  hasPagePermission,
  serializeEditorPermissions,
} from './permissions';

describe('granular role permissions', () => {
  it('allows everything when effectivePermissions is null (unrestricted)', () => {
    expect(hasPagePermission(null, 'crm')).toBe(true);
    expect(hasActionPermission(null, 'crm:create')).toBe(true);
    expect(hasActionPermission(null, 'crm:bulk_import')).toBe(true);
    expect(hasActionPermission(null, 'crm:delete')).toBe(true);
  });

  it('keeps backward compatibility for legacy roles storing only page keys', () => {
    const legacy = ['dashboard', 'crm'];
    expect(hasPagePermission(legacy, 'crm')).toBe(true);
    expect(hasActionPermission(legacy, 'crm:create')).toBe(true);
    expect(hasActionPermission(legacy, 'crm:bulk_import')).toBe(true);
    expect(hasActionPermission(legacy, 'crm:edit')).toBe(true);
    expect(hasActionPermission(legacy, 'crm:delete')).toBe(true);
    expect(hasPagePermission(legacy, 'plans')).toBe(false);
    expect(hasActionPermission(legacy, 'plans:create')).toBe(false);
  });

  it('enforces granular actions like CRM create-only (no bulk import, no edit, no delete)', () => {
    const granular = ['dashboard', 'crm', 'crm:view', 'crm:create'];
    expect(hasPagePermission(granular, 'crm')).toBe(true);
    expect(hasActionPermission(granular, 'crm:create')).toBe(true);
    expect(hasActionPermission(granular, 'crm:bulk_import')).toBe(false);
    expect(hasActionPermission(granular, 'crm:edit')).toBe(false);
    expect(hasActionPermission(granular, 'crm:delete')).toBe(false);
  });

  it('supports explicit read-only mode when only :view is stored', () => {
    const readOnly = ['dashboard', 'crm', 'crm:view'];
    expect(hasPagePermission(readOnly, 'crm')).toBe(true);
    expect(hasActionPermission(readOnly, 'crm:create')).toBe(false);
    expect(hasActionPermission(readOnly, 'crm:bulk_import')).toBe(false);
    expect(hasActionPermission(readOnly, 'crm:edit')).toBe(false);
    expect(hasActionPermission(readOnly, 'crm:delete')).toBe(false);
  });

  it('expands legacy roles and serializes granular editor selections cleanly', () => {
    const expandedLegacy = expandPermissionsForEditor(['crm']);
    expect(expandedLegacy.has('crm')).toBe(true);
    expect(expandedLegacy.has('crm:create')).toBe(true);
    expect(expandedLegacy.has('crm:bulk_import')).toBe(true);
    expect(expandedLegacy.has('crm:edit')).toBe(true);
    expect(expandedLegacy.has('crm:delete')).toBe(true);

    expandedLegacy.delete('crm:bulk_import');
    expandedLegacy.delete('crm:edit');
    expandedLegacy.delete('crm:delete');

    const serialized = serializeEditorPermissions(expandedLegacy, ['dashboard', 'crm', 'plans']);
    expect(serialized).toEqual(['crm', 'crm:view', 'crm:create']);
  });

  it('controls crm:delete permission independently from other CRM actions', () => {
    const withoutDelete = ['dashboard', 'crm', 'crm:view', 'crm:create', 'crm:edit'];
    expect(hasActionPermission(withoutDelete, 'crm:edit')).toBe(true);
    expect(hasActionPermission(withoutDelete, 'crm:delete')).toBe(false);

    const withDelete = [...withoutDelete, 'crm:delete'];
    expect(hasActionPermission(withDelete, 'crm:delete')).toBe(true);
  });

  it('controls historical period selector permissions independently for billing and payments', () => {
    const currentOnly = ['dashboard', 'billing', 'billing:view', 'payments', 'payments:view', 'payments:register'];
    expect(hasActionPermission(currentOnly, 'billing:periods')).toBe(false);
    expect(hasActionPermission(currentOnly, 'payments:periods')).toBe(false);
    expect(hasActionPermission(currentOnly, 'payments:register')).toBe(true);

    const withHistory = [...currentOnly, 'billing:periods', 'payments:periods'];
    expect(hasActionPermission(withHistory, 'billing:periods')).toBe(true);
    expect(hasActionPermission(withHistory, 'payments:periods')).toBe(true);
  });
});
