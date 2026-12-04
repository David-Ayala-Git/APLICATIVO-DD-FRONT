import { Role } from '../models';

export interface PermissionAction {
  /** Clave persistida en custom_role.permissions, ej. "crm:create". */
  key: string;
  label: string;
}

/**
 * Catalogo de acciones granulares por cada pagina/modulo.
 * Convencion de almacenamiento en custom_role.permissions (JSONB List<String>):
 * - "crm"        -> acceso a la pagina /app/crm (compatibilidad con sidebar y guard)
 * - "crm:view"   -> marca que el modulo usa permisos granulares (si no hay mas "crm:*", es solo lectura)
 * - "crm:create" -> habilita la accion especifica dentro de /app/crm
 *
 * Compatibilidad con roles antiguos: si un rol solo contiene "crm" sin ninguna
 * clave "crm:*", se interpreta como acceso completo a ese modulo hasta que se edite.
 */
export const PAGE_ACTIONS: Record<string, PermissionAction[]> = {
  crm: [
    { key: 'crm:create', label: 'Crear clientes' },
    { key: 'crm:bulk_import', label: 'Cargue masivo' },
    { key: 'crm:edit', label: 'Editar clientes' },
    { key: 'crm:delete', label: 'Eliminar clientes' },
  ],
  plans: [
    { key: 'plans:create', label: 'Crear planes' },
    { key: 'plans:edit', label: 'Editar planes' },
    { key: 'plans:toggle', label: 'Habilitar / deshabilitar' },
    { key: 'plans:delete', label: 'Eliminar planes' },
  ],
  mikrotik: [
    { key: 'mikrotik:create_router', label: 'Registrar routers' },
    { key: 'mikrotik:actions', label: 'Cortes, reactivaciones y colas' },
  ],
  gpon: [
    { key: 'gpon:register', label: 'Registrar ONUs' },
    { key: 'gpon:authorize', label: 'Autorizar ONUs' },
    { key: 'gpon:signal', label: 'Actualizar senal optica' },
  ],
  coverage: [
    { key: 'coverage:create_node', label: 'Registrar nodos / NAP' },
    { key: 'coverage:edit_node', label: 'Editar nodos' },
    { key: 'coverage:move_node', label: 'Mover nodos en mapa' },
    { key: 'coverage:delete_node', label: 'Eliminar nodos' },
    { key: 'coverage:nap_ports', label: 'Asignar / liberar puertos NAP' },
    { key: 'coverage:fiber_links', label: 'Trazados de fibra optica' },
  ],
  inventory: [
    { key: 'inventory:create', label: 'Registrar equipos' },
    { key: 'inventory:edit', label: 'Editar equipos' },
    { key: 'inventory:assign', label: 'Asignar a clientes' },
    { key: 'inventory:delete', label: 'Eliminar equipos' },
  ],
  billing: [
    { key: 'billing:periods', label: 'Consultar periodos anteriores' },
    { key: 'billing:run', label: 'Facturacion masiva' },
    { key: 'billing:create', label: 'Emitir factura manual' },
    { key: 'billing:edit', label: 'Editar facturas' },
    { key: 'billing:delete', label: 'Eliminar facturas' },
  ],
  payments: [
    { key: 'payments:periods', label: 'Consultar periodos anteriores' },
    { key: 'payments:register', label: 'Registrar pago manual' },
    { key: 'payments:edit', label: 'Editar pagos' },
    { key: 'payments:delete', label: 'Eliminar pagos' },
  ],
  contracts: [
    { key: 'contracts:create', label: 'Crear contratos' },
    { key: 'contracts:sign', label: 'Firmar contratos' },
  ],
  tickets: [
    { key: 'tickets:create', label: 'Crear tickets' },
    { key: 'tickets:assign', label: 'Asignar tecnico' },
    { key: 'tickets:manage', label: 'Iniciar, resolver y cerrar' },
  ],
  technicians: [
    { key: 'technicians:create', label: 'Registrar tecnicos / estado' },
    { key: 'technicians:create_order', label: 'Crear ordenes' },
    { key: 'technicians:manage_order', label: 'Iniciar, editar y completar ordenes' },
    { key: 'technicians:delete_order', label: 'Eliminar ordenes' },
  ],
  activations: [
    { key: 'activations:cut', label: 'Cortar / suspender' },
    { key: 'activations:enable', label: 'Reactivar clientes' },
  ],
  whatsapp: [{ key: 'whatsapp:send', label: 'Enviar mensajes' }],
  ai: [
    { key: 'ai:create', label: 'Crear agentes IA' },
    { key: 'ai:chat', label: 'Usar chat IA' },
  ],
  settings: [
    { key: 'settings:branding', label: 'Marca y apariencia' },
    { key: 'settings:roles', label: 'Gestionar roles y permisos' },
    { key: 'settings:users', label: 'Crear usuarios' },
  ],
};

/** Acciones granulares por defecto para cada rol base al cargar una plantilla. */
const BASE_ROLE_DEFAULT_ACTIONS: Partial<Record<Role, Record<string, string[]>>> = {
  OPERADOR: {
    plans: [],
    billing: [],
    payments: [],
    mikrotik: ['mikrotik:actions'],
    technicians: ['technicians:create_order', 'technicians:manage_order'],
    ai: ['ai:chat'],
    settings: [],
  },
  CARTERA: {
    crm: ['crm:edit'],
    plans: [],
    contracts: [],
    tickets: ['tickets:create'],
    activations: ['activations:cut', 'activations:enable'],
    ai: ['ai:chat'],
    settings: [],
  },
  TECNICO: {
    crm: [],
    mikrotik: [],
    coverage: [],
    inventory: ['inventory:assign'],
    tickets: ['tickets:create', 'tickets:manage'],
    technicians: ['technicians:manage_order'],
    settings: [],
  },
};

export function pageActions(page: string): PermissionAction[] {
  return PAGE_ACTIONS[page] ?? [];
}

/** Comprueba si el rol tiene acceso a abrir la pagina/modulo. */
export function hasPagePermission(permissions: string[] | null, page: string): boolean {
  if (!permissions) {
    return true;
  }
  if (page === 'dashboard') {
    return true;
  }
  return (
    permissions.includes(page) ||
    permissions.includes(`${page}:view`) ||
    permissions.some((p) => p.startsWith(`${page}:`))
  );
}

/**
 * Comprueba si el usuario puede ejecutar una accion puntual (ej. "crm:create").
 * - `permissions === null`: sin rol personalizado -> permitido.
 * - Si no tiene acceso a la pagina padre -> denegado.
 * - Si el rol tiene claves granulares para esa pagina (`crm:*`), solo se permiten las listadas.
 * - Si el rol es legado (solo tiene `"crm"` sin `"crm:*"`), se permite todo en ese modulo.
 */
export function hasActionPermission(permissions: string[] | null, actionKey: string): boolean {
  if (!permissions) {
    return true;
  }
  const [page] = actionKey.split(':');
  if (!hasPagePermission(permissions, page)) {
    return false;
  }
  if (permissions.includes(actionKey)) {
    return true;
  }
  const hasGranularForPage = permissions.some((p) => p.startsWith(`${page}:`));
  return !hasGranularForPage;
}

/**
 * Expande los permisos guardados en BD al conjunto editable del modal de roles:
 * - Si una pagina esta en formato legado (ej. "crm" sin "crm:*"), marca la pagina
 *   y todas sus acciones para reflejar su comportamiento real.
 * - Si tiene formato granular ("crm", "crm:view", "crm:create"), marca solo las elegidas.
 */
export function expandPermissionsForEditor(stored: string[]): Set<string> {
  const result = new Set<string>();
  const pages = new Set<string>();

  for (const entry of stored) {
    const [page] = entry.split(':');
    if (page) {
      pages.add(page);
    }
  }

  for (const page of pages) {
    result.add(page);
    const actions = pageActions(page);
    if (actions.length === 0) {
      continue;
    }
    const hasGranular = stored.some((p) => p.startsWith(`${page}:`));
    if (!hasGranular) {
      for (const act of actions) {
        result.add(act.key);
      }
    } else {
      for (const act of actions) {
        if (stored.includes(act.key)) {
          result.add(act.key);
        }
      }
    }
  }

  return result;
}

/**
 * Serializa la seleccion del editor a la lista que se guarda en custom_role.permissions.
 * Para modulos con sub-permisos incluye "<modulo>:view" de forma explicita para
 * distinguir "solo lectura" (0 acciones) de un rol legado.
 */
export function serializeEditorPermissions(selected: Set<string>, orderedPages: string[]): string[] {
  const out: string[] = [];

  for (const page of orderedPages) {
    const actions = pageActions(page);
    const checkedActions = actions.filter((a) => selected.has(a.key));
    const pageEnabled = selected.has(page) || checkedActions.length > 0;
    if (!pageEnabled) {
      continue;
    }
    out.push(page);
    if (actions.length > 0) {
      out.push(`${page}:view`);
      for (const act of checkedActions) {
        out.push(act.key);
      }
    }
  }

  return out;
}

/** Construye la seleccion inicial del editor a partir de un rol base (plantilla). */
export function buildPresetEditorPermissions(role: Role, allowedPages: string[]): Set<string> {
  const result = new Set<string>();
  const overrides = BASE_ROLE_DEFAULT_ACTIONS[role] ?? {};

  for (const page of allowedPages) {
    result.add(page);
    const actions = pageActions(page);
    if (actions.length === 0) {
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(overrides, page)) {
      for (const key of overrides[page]) {
        result.add(key);
      }
    } else {
      for (const act of actions) {
        result.add(act.key);
      }
    }
  }

  return result;
}

export interface RolePermissionBadge {
  page: string;
  mode: 'full' | 'partial' | 'read';
  detail: string | null;
  tooltip: string;
}

/** Agrupa permisos planos ("crm", "crm:view", "crm:create") en chips legibles por modulo. */
export function summarizeStoredPermissions(
  stored: string[],
  labelResolver: (page: string) => { label: string; icon: string },
): (RolePermissionBadge & { label: string; icon: string })[] {
  const seenPages: string[] = [];
  for (const entry of stored) {
    const [page] = entry.split(':');
    if (page && !seenPages.includes(page)) {
      seenPages.push(page);
    }
  }

  return seenPages.map((page) => {
    const meta = labelResolver(page);
    const actions = pageActions(page);
    if (actions.length === 0) {
      return {
        page,
        label: meta.label,
        icon: meta.icon,
        mode: 'full',
        detail: null,
        tooltip: `${meta.label} · Acceso completo`,
      };
    }

    const enabledActions = actions.filter((a) => hasActionPermission(stored, a.key));
    if (enabledActions.length === actions.length) {
      return {
        page,
        label: meta.label,
        icon: meta.icon,
        mode: 'full',
        detail: null,
        tooltip: `${meta.label} · Todas las acciones (${actions.length}/${actions.length})`,
      };
    }
    if (enabledActions.length === 0) {
      return {
        page,
        label: meta.label,
        icon: meta.icon,
        mode: 'read',
        detail: 'solo lectura',
        tooltip: `${meta.label} · Solo lectura (sin acciones de escritura)`,
      };
    }
    return {
      page,
      label: meta.label,
      icon: meta.icon,
      mode: 'partial',
      detail: `${enabledActions.length}/${actions.length}`,
      tooltip: `${meta.label}: ${enabledActions.map((a) => a.label).join(', ')}`,
    };
  });
}
