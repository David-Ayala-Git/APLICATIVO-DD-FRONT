import { Injectable, Signal, computed, effect, inject, signal } from '@angular/core';
import { Observable, catchError, finalize, map, of, shareReplay, switchMap } from 'rxjs';

import { AuthApi } from '../api';
import { matchesBaseRoleName } from '../auth/access';
import { AuthService } from '../auth/auth.service';
import { hasActionPermission, hasPagePermission } from '../auth/permissions';
import { CustomRole, Tenant } from '../models';
import { applyBrandTheme } from './brand-theme';
import { applySidebarColors, loadSidebarColors } from './sidebar-theme';

/**
 * Tenant de la sesion (el que indica el claim del JWT), compartido por toda la
 * consola: el sidebar lo usa para el nombre y el plan, Modulos para los
 * interruptores y cualquier pantalla puede apagar una funcionalidad puntual
 * leyendo `config` sin volver a pedirlo. Una sola fuente evita que, tras
 * cambiar algo en Modulos, otra pantalla siga mostrando el dato viejo.
 */
@Injectable({ providedIn: 'root' })
export class TenantService {
  private readonly authApi = inject(AuthApi);
  private readonly auth = inject(AuthService);

  private readonly tenantSignal = signal<Tenant | null>(null);
  private readonly loadingSignal = signal(false);
  /** Roles del proveedor actual (se cargan junto con el tenant antes de abrir el shell). */
  private readonly customRolesSignal = signal<CustomRole[]>([]);
  /** true una vez terminada la carga inicial de tenant + roles del slug en sesion. */
  private readonly rolesLoadedSignal = signal(false);
  /** Slug para el que ya hay respuesta completa (tenant + roles). */
  private loadedSlug: string | null = null;
  private inFlight$: Observable<Tenant | null> | null = null;

  readonly tenant = this.tenantSignal.asReadonly();
  readonly loading = this.loadingSignal.asReadonly();

  /** true cuando ya conocemos el tenant y sus roles (o cuando el usuario es SUPER_ADMIN). */
  readonly ready = computed(() => {
    const user = this.auth.user();
    if (!user || user.role === 'SUPER_ADMIN' || !this.auth.tenantSlug()) {
      return true;
    }
    return this.rolesLoadedSignal() && this.tenantSignal() !== null;
  });

  /** Colores del proveedor en toda la consola; al cerrar sesion limpia el estado y vuelve el tema base. */
  private readonly brandEffect = effect(() => {
    const authed = this.auth.isAuthenticated();
    if (!authed) {
      this.tenantSignal.set(null);
      this.customRolesSignal.set([]);
      this.rolesLoadedSignal.set(false);
      this.loadedSlug = null;
      this.inFlight$ = null;
    }
    const tenant = authed ? this.tenantSignal() : null;
    applyBrandTheme(tenant);
    applySidebarColors(
      authed ? loadSidebarColors(tenant?.slug ?? this.auth.tenantSlug(), tenant) : null,
    );
  });

  /** Tras guardar en Configuracion: refleja el tenant devuelto sin volver a pedirlo. */
  replaceTenant(tenant: Tenant): void {
    if (tenant.slug === this.auth.tenantSlug()) {
      this.tenantSignal.set(tenant);
    }
  }

  refresh(): void {
    this.load(true).subscribe();
  }

  /**
   * Para los guards: espera a que carguen tanto el tenant como los roles del
   * proveedor antes de activar /app/*, evitando que el sidebar muestre todos
   * los modulos por un instante al recargar la pagina.
   */
  ensureLoaded(): Observable<Tenant | null> {
    const slug = this.auth.tenantSlug();
    if (!slug) {
      this.tenantSignal.set(null);
      this.customRolesSignal.set([]);
      this.rolesLoadedSignal.set(true);
      this.loadedSlug = null;
      return of(null);
    }
    if (this.loadedSlug === slug && this.rolesLoadedSignal()) {
      return of(this.tenantSignal());
    }
    return this.load(false);
  }

  private load(force: boolean): Observable<Tenant | null> {
    const slug = this.auth.tenantSlug();
    if (!slug) {
      this.tenantSignal.set(null);
      this.customRolesSignal.set([]);
      this.rolesLoadedSignal.set(true);
      this.loadedSlug = null;
      return of(null);
    }
    if (!force && this.inFlight$) {
      return this.inFlight$;
    }
    if (this.loadedSlug !== slug) {
      this.rolesLoadedSignal.set(false);
    }
    this.loadingSignal.set(true);

    const request$ = this.authApi.tenants().pipe(
      catchError(() => of([] as Tenant[])),
      switchMap((tenants) => {
        const tenant = tenants.find((t) => t.slug === slug) ?? null;
        if (!tenant) {
          this.customRolesSignal.set([]);
          this.rolesLoadedSignal.set(true);
          this.tenantSignal.set(null);
          this.loadedSlug = slug;
          return of(null);
        }
        return this.authApi.roles(tenant.id).pipe(
          catchError(() => of([] as CustomRole[])),
          map((roles) => {
            // Publicamos roles antes que tenant para que el primer render ya salga filtrado.
            this.customRolesSignal.set(roles);
            this.rolesLoadedSignal.set(true);
            this.tenantSignal.set(tenant);
            this.loadedSlug = slug;
            return tenant;
          }),
        );
      }),
      finalize(() => {
        this.loadingSignal.set(false);
        this.inFlight$ = null;
      }),
      shareReplay(1),
    );

    this.inFlight$ = request$;
    return request$;
  }

  /** true si el modulo tiene una fila en tenant_module con enabled = true. */
  moduleEnabled(moduleKey: string): Signal<boolean> {
    return computed(
      () => this.tenantSignal()?.modules.find((m) => m.moduleKey === moduleKey)?.enabled ?? false,
    );
  }

  /**
   * Interruptor fino dentro de un modulo (p. ej. "billing.manualPayments"),
   * guardado en el JSON `config` de tenant_module. A diferencia del modulo en
   * si, esto NO lo valida ningun backend: es una preferencia que cada pantalla
   * respeta por su cuenta. Por defecto queda visible (true) salvo que un admin
   * lo haya apagado explicitamente desde Modulos - asi un tenant que nunca
   * toco el interruptor no pierde nada que ya tenia.
   */
  featureEnabled(moduleKey: string, featureKey: string): Signal<boolean> {
    return computed(() => {
      const config = this.tenantSignal()?.modules.find((m) => m.moduleKey === moduleKey)?.config;
      return config?.[featureKey] !== false;
    });
  }

  /**
   * Claves de pagina que el usuario de la sesion puede ver, segun su rol
   * personalizado (Configuracion > Usuarios y roles). `null` = sin restriccion
   * (no tiene rol personalizado asignado, o aun no termino de cargar): el
   * comportamiento por defecto es ver todo, igual que antes de que existiera
   * esto. Esto solo oculta enlaces del menu - ningun backend lo valida todavia.
   */
  readonly effectivePermissions = computed<string[] | null>(() => {
    const user = this.auth.user();
    if (!user || user.role === 'SUPER_ADMIN') {
      return null;
    }
    // Mientras no terminen de cargar los roles del proveedor, no exponer modulos de mas.
    if (!this.rolesLoadedSignal()) {
      return [];
    }
    const roles = this.customRolesSignal();
    const matched = user.customRoleId
      ? roles.find((r) => r.id === user.customRoleId)
      : roles.find((r) => matchesBaseRoleName(r.name, user.role));

    if (!matched) {
      return null;
    }
    // Un rol deshabilitado restringe el acceso a las paginas adicionales hasta reactivarlo.
    if (matched.enabled === false) {
      return [];
    }
    return matched.permissions;
  });

  /** Signal reactivo: true si el usuario puede ejecutar la accion granular (ej. "crm:create"). */
  can(actionKey: string): Signal<boolean> {
    return computed(() => hasActionPermission(this.effectivePermissions(), actionKey));
  }

  /** Comprobacion imperativa de acceso a pagina segun permisos granulares. */
  hasPage(page: string): boolean {
    return hasPagePermission(this.effectivePermissions(), page);
  }

  /** Comprobacion imperativa de accion granular (ej. "crm:create"). */
  hasAction(actionKey: string): boolean {
    return hasActionPermission(this.effectivePermissions(), actionKey);
  }
}
