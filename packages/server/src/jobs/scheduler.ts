import PgBoss from 'pg-boss';

export interface EscalationExpiryJob {
  tenantId: string;
  escalationId: string;
}

export interface SpecialistSlaJob {
  tenantId: string;
  escalationId: string;
  specialistId: string;
}

export interface WebhookDeliveryJob {
  tenantId: string;
  escalationId: string;
  apiKeyId: string;
  url: string;
  payload: unknown;
}

export interface JobSchedulerHandlers {
  onExpire: (job: EscalationExpiryJob) => Promise<void>;
  onSpecialistSlaBreach: (job: SpecialistSlaJob) => Promise<void>;
  onDeliverWebhook: (job: WebhookDeliveryJob) => Promise<void>;
}

export interface JobScheduler {
  start(handlers: JobSchedulerHandlers): Promise<void>;
  scheduleExpiry(job: EscalationExpiryJob, expiresAt: Date): Promise<void>;
  scheduleSpecialistSla(job: SpecialistSlaJob, deadlineAt: Date): Promise<void>;
  scheduleWebhook(job: WebhookDeliveryJob): Promise<void>;
  stop(): Promise<void>;
}

const QUEUE_EXPIRE = 'ta-escalation-expire';
const QUEUE_SLA = 'ta-specialist-sla';
const QUEUE_WEBHOOK = 'ta-webhook-deliver';

/**
 * Production durable scheduler powered by pg-boss (MIT, zero Redis/Temporal).
 */
export class PgBossScheduler implements JobScheduler {
  private readonly boss: PgBoss;

  constructor(connectionString: string) {
    this.boss = new PgBoss(connectionString);
    this.boss.on('error', (err) => {
      console.error('[true-autonomy/pg-boss] Scheduler error:', err);
    });
  }

  async start(handlers: JobSchedulerHandlers): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(QUEUE_EXPIRE);
    await this.boss.createQueue(QUEUE_SLA);
    await this.boss.createQueue(QUEUE_WEBHOOK);

    await this.boss.work<EscalationExpiryJob>(QUEUE_EXPIRE, async (jobs) => {
      for (const job of jobs) {
        await handlers.onExpire(job.data);
      }
    });

    await this.boss.work<SpecialistSlaJob>(QUEUE_SLA, async (jobs) => {
      for (const job of jobs) {
        await handlers.onSpecialistSlaBreach(job.data);
      }
    });

    await this.boss.work<WebhookDeliveryJob>(QUEUE_WEBHOOK, async (jobs) => {
      for (const job of jobs) {
        await handlers.onDeliverWebhook(job.data);
      }
    });
  }

  async scheduleExpiry(job: EscalationExpiryJob, expiresAt: Date): Promise<void> {
    await this.boss.send(QUEUE_EXPIRE, job, {
      startAfter: expiresAt,
      singletonKey: `expire:${job.escalationId}`,
      retryLimit: 3,
      retryBackoff: true,
    });
  }

  async scheduleSpecialistSla(job: SpecialistSlaJob, deadlineAt: Date): Promise<void> {
    await this.boss.send(QUEUE_SLA, job, {
      startAfter: deadlineAt,
      singletonKey: `sla:${job.escalationId}:${job.specialistId}`,
      retryLimit: 3,
      retryBackoff: true,
    });
  }

  async scheduleWebhook(job: WebhookDeliveryJob): Promise<void> {
    await this.boss.send(QUEUE_WEBHOOK, job, {
      singletonKey: `webhook:${job.escalationId}:${Date.now()}`,
      retryLimit: 6,
      retryDelay: 5,
      retryBackoff: true,
    });
  }

  async stop(): Promise<void> {
    await this.boss.stop();
  }
}

/**
 * Zero-dependency in-memory scheduler for PGlite tests and embedded runs.
 */
export class InMemoryScheduler implements JobScheduler {
  private handlers?: JobSchedulerHandlers;
  public readonly scheduledExpiries: { job: EscalationExpiryJob; expiresAt: Date }[] = [];
  public readonly scheduledSlas: { job: SpecialistSlaJob; deadlineAt: Date }[] = [];
  public readonly deliveredWebhooks: WebhookDeliveryJob[] = [];

  async start(handlers: JobSchedulerHandlers): Promise<void> {
    this.handlers = handlers;
  }

  async scheduleExpiry(job: EscalationExpiryJob, expiresAt: Date): Promise<void> {
    this.scheduledExpiries.push({ job, expiresAt });
  }

  async scheduleSpecialistSla(job: SpecialistSlaJob, deadlineAt: Date): Promise<void> {
    this.scheduledSlas.push({ job, deadlineAt });
  }

  async scheduleWebhook(job: WebhookDeliveryJob): Promise<void> {
    this.deliveredWebhooks.push(job);
    if (this.handlers) {
      await this.handlers.onDeliverWebhook(job);
    }
  }

  async flushDue(now: Date): Promise<void> {
    if (!this.handlers) return;
    for (const item of [...this.scheduledSlas]) {
      if (item.deadlineAt.getTime() <= now.getTime()) {
        await this.handlers.onSpecialistSlaBreach(item.job);
      }
    }
    for (const item of [...this.scheduledExpiries]) {
      if (item.expiresAt.getTime() <= now.getTime()) {
        await this.handlers.onExpire(item.job);
      }
    }
  }

  async stop(): Promise<void> {
    // No open handles to close.
  }
}
