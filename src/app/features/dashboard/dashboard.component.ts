import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { catchError, of } from 'rxjs';

import { BillingApi, CrmApi, NetworkApi, ReportsApi, SupportApi } from '../../core/api';
import { baseRoleDisplayName, canAccessPage } from '../../core/auth/access';
import { AuthService } from '../../core/auth/auth.service';
import {
  Client,
  ExecutiveReport,
  Invoice,
  MikrotikRouter,
  Onu,
  Plan,
  Ticket,
} from '../../core/models';
import { collection } from '../../core/state/collection';
import { TenantService } from '../../core/state/tenant.service';
import { BarChartComponent, BarDatum } from '../../shared/components/bar-chart.component';
import { StatCardComponent } from '../../shared/components/stat-card.component';
import { StatusBadgeComponent } from '../../shared/components/status-badge.component';
import { TablePagerComponent } from '../../shared/components/table-pager.component';
import { RippleDirective } from '../../shared/directives/ripple.directive';
import {
  cop,
  copCompact,
  currentPeriod,
  lastPeriods,
  monthShort,
  normalize,
  percent,
  periodLabel,
} from '../../shared/format';
import { priorityLabel, technologyLabel, ticketStatusLabel } from '../../shared/labels';
import { paginate } from '../../shared/pagination';

/**
 * Tablero gerencial adaptativo por rol y permisos: muestra y consulta
 * unicamente los bloques (CRM, cartera/facturacion, planes, red, soporte y
 * reportes) autorizados para la sesion actual.
 */
@Component({
  selector: 'app-dashboard',
  imports: [
    DatePipe,
    RouterLink,
    StatCardComponent,
    StatusBadgeComponent,
    BarChartComponent,
    TablePagerComponent,
    RippleDirective,
  ],
  templateUrl: './dashboard.component.html',
})
export class DashboardComponent {
  private readonly auth = inject(AuthService);
  private readonly tenantService = inject(TenantService);
  private readonly crm = inject(CrmApi);
  private readonly billing = inject(BillingApi);
  private readonly network = inject(NetworkApi);
  private readonly support = inject(SupportApi);
  private readonly reports = inject(ReportsApi);

  // ---------- Permisos visibles por seccion segun rol y permisos del usuario ----------

  private canSee(page: string): boolean {
    if (!this.tenantService.ready()) {
      return false;
    }
    return (
      canAccessPage(page, this.auth.role(), this.tenantService.tenant()) &&
      this.tenantService.hasPage(page)
    );
  }

  /** Solo un administrador sin rol personalizado restrictivo ve la serie historica de 12 meses. */
  protected readonly isFullAdmin = computed(() => {
    const role = this.auth.role();
    const hasCustomRestrictions = this.tenantService.effectivePermissions() !== null;
    return (role === 'ADMIN_ISP' || role === 'SUPER_ADMIN') && !hasCustomRestrictions;
  });

  protected readonly currentPeriodValue = currentPeriod();
  protected readonly currentPeriodLabel = periodLabel(this.currentPeriodValue);

  protected readonly showCrm = computed(() => this.canSee('crm'));
  protected readonly showPlans = computed(() => this.canSee('plans'));
  protected readonly showBilling = computed(() => this.canSee('billing'));
  protected readonly showPayments = computed(() => this.canSee('payments'));
  protected readonly showFinance = computed(() => this.showBilling() || this.showPayments());
  protected readonly showMikrotik = computed(() => this.canSee('mikrotik'));
  protected readonly showGpon = computed(() => this.canSee('gpon'));
  protected readonly showNetwork = computed(() => this.showMikrotik() || this.showGpon());
  protected readonly showTickets = computed(() => this.canSee('tickets'));
  protected readonly showReports = computed(() => this.canSee('reports'));

  protected readonly hasAnyWidget = computed(
    () =>
      this.showCrm() ||
      this.showFinance() ||
      this.showNetwork() ||
      this.showPlans() ||
      this.showTickets() ||
      this.showReports(),
  );

  protected readonly roleTitle = computed(() => {
    const role = this.auth.role();
    return role ? baseRoleDisplayName(role) : 'Usuario';
  });

  protected readonly visibleDomainsLabel = computed(() => {
    const parts: string[] = [];
    if (this.showCrm()) parts.push('CRM');
    if (this.showFinance()) parts.push('facturacion y cartera');
    if (this.showPlans()) parts.push('planes');
    if (this.showNetwork()) parts.push('red');
    if (this.showTickets()) parts.push('soporte');
    if (this.showReports()) parts.push('reportes');
    if (parts.length === 0) {
      return 'Sin modulos operativos habilitados para tu rol';
    }
    return `Datos en vivo de ${parts.join(', ')}`;
  });

  protected readonly clients = collection(
    () =>
      this.showCrm() || this.showPlans() || this.showTickets()
        ? this.crm.clients().pipe(catchError(() => of([] as Client[])))
        : of([] as Client[]),
    [] as Client[],
  );
  protected readonly plans = collection(
    () =>
      this.showPlans()
        ? this.crm.plans().pipe(catchError(() => of([] as Plan[])))
        : of([] as Plan[]),
    [] as Plan[],
  );
  protected readonly invoices = collection(
    () =>
      this.showFinance()
        ? this.billing.invoices().pipe(catchError(() => of([] as Invoice[])))
        : of([] as Invoice[]),
    [] as Invoice[],
  );
  protected readonly routers = collection(
    () =>
      this.showMikrotik()
        ? this.network.routers().pipe(catchError(() => of([] as MikrotikRouter[])))
        : of([] as MikrotikRouter[]),
    [] as MikrotikRouter[],
  );
  protected readonly onus = collection(
    () =>
      this.showGpon()
        ? this.network.onus().pipe(catchError(() => of([] as Onu[])))
        : of([] as Onu[]),
    [] as Onu[],
  );
  protected readonly tickets = collection(
    () =>
      this.showTickets()
        ? this.support.tickets().pipe(catchError(() => of([] as Ticket[])))
        : of([] as Ticket[]),
    [] as Ticket[],
  );
  protected readonly report = collection(
    () =>
      this.showReports()
        ? this.reports.current().pipe(catchError(() => of(null)))
        : of(null),
    null as ExecutiveReport | null,
  );

  private lastAccessKey = '';

  constructor() {
    // Cuando termina de cargar el tenant o los roles personalizados, sincroniza solo los datos permitidos.
    effect(() => {
      const key = [
        this.showCrm(),
        this.showPlans(),
        this.showFinance(),
        this.showMikrotik(),
        this.showGpon(),
        this.showTickets(),
        this.showReports(),
      ].join('|');
      if (key === this.lastAccessKey) {
        return;
      }
      const firstRun = this.lastAccessKey === '';
      this.lastAccessKey = key;
      if (!firstRun) {
        this.reloadAll();
      }
    });
  }

  protected readonly loading = computed(
    () =>
      (this.showCrm() && this.clients.loading()) ||
      (this.showFinance() && this.invoices.loading()) ||
      (this.showNetwork() && (this.routers.loading() || this.onus.loading())) ||
      (this.showTickets() && this.tickets.loading()) ||
      (this.showReports() && this.report.loading()),
  );

  // ---------- Metricas de cabecera ----------

  protected readonly clientStats = computed(() => {
    const all = this.clients.value();
    const active = all.filter((c) => c.status === 'ACTIVE').length;
    return {
      total: all.length,
      active,
      suspended: all.filter((c) => c.status === 'SUSPENDED').length,
      activeShare: all.length > 0 ? (active / all.length) * 100 : 0,
    };
  });

  /** Recaudo del periodo en curso = facturas pagadas del mes mas reciente. */
  protected readonly monthRevenue = computed(() => {
    const period = lastPeriods(1)[0];
    return this.invoices
      .value()
      .filter((i) => i.period === period && i.status === 'PAID')
      .reduce((sum, i) => sum + Number(i.amount ?? 0), 0);
  });

  protected readonly overdue = computed(() => {
    const rows = this.invoices.value().filter((i) => i.status === 'OVERDUE');
    return {
      count: rows.length,
      amount: rows.reduce((sum, i) => sum + Number(i.amount ?? 0), 0),
    };
  });

  protected readonly pendingInvoices = computed(() => {
    const rows = this.invoices.value().filter((i) => i.status === 'PENDING');
    return {
      count: rows.length,
      amount: rows.reduce((sum, i) => sum + Number(i.amount ?? 0), 0),
    };
  });

  protected readonly collectionRate = computed(() => {
    const period = lastPeriods(1)[0];
    const current = this.invoices.value().filter((i) => i.period === period && i.status !== 'CANCELLED');
    const billed = current.reduce((sum, i) => sum + Number(i.amount ?? 0), 0);
    const paid = current
      .filter((i) => i.status === 'PAID')
      .reduce((sum, i) => sum + Number(i.amount ?? 0), 0);
    return billed > 0 ? (paid / billed) * 100 : 0;
  });

  // ---------- Grafico de recaudo ----------

  protected readonly revenueBars = computed<BarDatum[]>(() => {
    const invoices = this.invoices.value();
    const periods = this.isFullAdmin() ? lastPeriods(12) : [this.currentPeriodValue];
    return periods.map((period) => {
      const paid = invoices
        .filter((i) => i.period === period && i.status === 'PAID')
        .reduce((sum, i) => sum + Number(i.amount ?? 0), 0);
      return { label: monthShort(period), value: paid, display: copCompact(paid) };
    });
  });

  protected readonly hasRevenueData = computed(() =>
    this.revenueBars().some((bar) => bar.value > 0),
  );

  // ---------- Salud de la red ----------

  protected readonly networkStats = computed(() => {
    const routers = this.routers.value();
    const onus = this.onus.value();
    return {
      routersOnline: routers.filter((r) => r.status === 'ONLINE').length,
      routersTotal: routers.length,
      onusOnline: onus.filter((o) => o.status === 'ONLINE').length,
      onusTotal: onus.length,
      onusLos: onus.filter((o) => o.status === 'LOS').length,
      onusPending: onus.filter((o) => o.status === 'UNAUTHORIZED').length,
      olts: new Set(onus.map((o) => o.oltName)).size,
      ponPorts: new Set(onus.map((o) => `${o.oltName}|${o.ponPort}`)).size,
    };
  });

  protected readonly onuHealthPct = computed(() => {
    const { onusOnline, onusTotal } = this.networkStats();
    return onusTotal > 0 ? Math.round((onusOnline / onusTotal) * 100) : 0;
  });

  // ---------- Distribucion por plan ----------

  protected readonly planDistribution = computed(() => {
    const clients = this.clients.value();
    return this.plans
      .value()
      .map((plan) => ({
        plan,
        badge: technologyLabel(plan.technology).badge,
        count: clients.filter((c) => c.planId === plan.id).length,
      }))
      .sort((a, b) => b.count - a.count);
  });

  protected readonly unassignedClients = computed(
    () => this.clients.value().filter((c) => !c.planId).length,
  );

  // ---------- Tickets ----------

  protected readonly ticketSearch = signal('');

  protected readonly openTickets = computed(() => {
    const term = normalize(this.ticketSearch());
    return this.tickets
      .value()
      .filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS')
      .filter((t) =>
        !term
          ? true
          : [t.reason, this.clientName(t.clientId)].map((v) => normalize(v)).some((v) => v.includes(term)),
      )
      .sort((a, b) => priorityWeight(b.priority) - priorityWeight(a.priority));
  });

  protected readonly ticketsPager = paginate(this.openTickets, 5);

  protected readonly urgentCount = computed(
    () => this.tickets.value().filter((t) => t.priority === 'URGENT' && t.status !== 'CLOSED').length,
  );

  protected clientName(clientId: string): string {
    return this.clients.value().find((c) => c.id === clientId)?.fullName ?? 'Cliente';
  }

  protected reloadAll(): void {
    this.clients.reload();
    this.plans.reload();
    this.invoices.reload();
    this.routers.reload();
    this.onus.reload();
    this.tickets.reload();
    this.report.reload();
  }

  protected readonly cop = cop;
  protected readonly copCompact = copCompact;
  protected readonly percent = percent;
  protected readonly priorityLabel = priorityLabel;
  protected readonly ticketStatusLabel = ticketStatusLabel;
}

function priorityWeight(priority: string): number {
  return { URGENT: 4, HIGH: 3, MEDIUM: 2, LOW: 1 }[priority] ?? 0;
}
