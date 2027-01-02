import type {
  AppSettings,
  EntityType,
  LookupProgress,
  TaxLookupResult,
} from '../types';
import { getSmartCachedResult, saveCachedResult } from './db';
import {
  getCloudCachedMst,
  getPublicMstRecord,
  saveCloudCachedMst,
  savePublicMstRecord,
} from './cloudSyncService';
import { fetchTaxLookup, sleepWithAbort, TaxApiError } from './taxApiClient';
import {
  batchLookupMstsFromD1,
  isD1HitStale,
  mergeFreshResultWithD1Fallback,
  queueBusinessSyncToD1,
  taxResultToD1SyncRow,
  type D1LookupHit,
} from './d1DirectoryService';

export interface QueueTask {
  lookupKey: string;
  mstChuan: string;
  entityType: EntityType;
  retryCount: number;
  notBefore: number;
}

export interface QueueCallbacks {
  onTaskStart: (lookupKey: string) => void;
  onTaskSuccess: (lookupKey: string, result: TaxLookupResult, fromCache: boolean) => void;
  onTaskError: (lookupKey: string, message: string) => void;
  onProgress: (progress: LookupProgress) => void;
  onComplete: (stoppedByUser: boolean) => void;
}

const RETRY_BACKOFF_MS = [2000, 5000];
const MAX_RETRIES = 2;

/**
 * Động cơ Hàng đợi Tra cứu An Toàn:
 * - Tốc độ an toàn theo nguồn: HYBRID/GDT mặc định 1 luồng (tối đa 2), delay 1200ms; VIETQR 2 luồng, delay 500ms.
 * - Tự động thử lại tối đa 2 lần (đẩy xuống cuối hàng đợi, giãn cách 2s -> 5s) khi gặp 422/429/502/503/504.
 * - Hỗ trợ Tạm dừng / Tiếp tục / Dừng tức thì và tính ETA theo thời gian thực.
 */
export class LookupQueueEngine {
  private queue: QueueTask[] = [];
  private abortController: AbortController | null = null;
  private running = false;
  private paused = false;
  private stoppedByUser = false;
  private pauseWaiters: Array<() => void> = [];

  private totalUnique = 0;
  private processedUnique = 0;
  private cacheHits = 0;
  private highRiskCount = 0;
  private errorCount = 0;
  private startedAt: number | null = null;
  private currentMst = '';

  public isRunning(): boolean {
    return this.running;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
  }

  public resume(): void {
    if (!this.running || !this.paused) return;
    this.paused = false;
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
  }

  public stop(): void {
    if (!this.running) return;
    this.stoppedByUser = true;
    this.paused = false;
    this.queue = [];
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
    this.abortController?.abort();
  }

  public async run(params: {
    tasks: Array<{ lookupKey: string; mstChuan: string; entityType: EntityType }>;
    settings: AppSettings;
    bypassCache: boolean;
    cloudUserId?: string;
    callbacks: QueueCallbacks;
  }): Promise<void> {
    if (this.running) return;

    const { tasks, settings, bypassCache, cloudUserId, callbacks } = params;
    if (tasks.length === 0) {
      callbacks.onComplete(false);
      return;
    }

    this.running = true;
    this.paused = false;
    this.stoppedByUser = false;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    this.queue = tasks.map((t) => ({
      ...t,
      retryCount: 0,
      notBefore: 0,
    }));

    this.totalUnique = tasks.length;
    this.processedUnique = 0;
    this.cacheHits = 0;
    this.highRiskCount = 0;
    this.errorCount = 0;
    this.startedAt = Date.now();
    this.currentMst = '';

    const isDirectMultiSource = settings.provider === 'vietqr' || settings.provider === 'hybrid';
    const concurrency = isDirectMultiSource
      ? 1
      : Math.min(Math.max(settings.gdtConcurrency, 1), 2);

    const delayBetweenMs = isDirectMultiSource
      ? Math.min(Math.max(settings.vietqrDelayMs, 250), 1500)
      : Math.max(settings.gdtDelayMs, 1200);

    const emitProgress = () => {
      const elapsedSec = this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0;
      const remaining = Math.max(this.totalUnique - this.processedUnique, 0);
      let etaSeconds: number | null = null;
      if (this.processedUnique > 0 && remaining > 0) {
        const avgPerItem = elapsedSec / this.processedUnique;
        etaSeconds = Math.ceil(avgPerItem * remaining);
      } else if (remaining === 0) {
        etaSeconds = 0;
      }

      callbacks.onProgress({
        running: this.running,
        paused: this.paused,
        processedUnique: this.processedUnique,
        totalUnique: this.totalUnique,
        cacheHits: this.cacheHits,
        highRiskCount: this.highRiskCount,
        errorCount: this.errorCount,
        startedAt: this.startedAt,
        etaSeconds,
        currentMst: this.currentMst,
      });
    };

    emitProgress();

    // Tầng siêu tốc: tra lô trước từ Kho Cloudflare D1 (586K+ DN, ~50ms/80 MST, 0 CAPTCHA, 0 giới hạn VietQR)
    let d1PrefetchMap: Record<string, D1LookupHit> = {};
    if (!bypassCache && settings.provider !== 'gdt') {
      try {
        this.currentMst = 'Đang đối chiếu nhanh với Kho D1...';
        emitProgress();
        d1PrefetchMap = await batchLookupMstsFromD1(
          tasks.map((t) => t.mstChuan),
          settings,
          signal,
        );
      } catch {
        d1PrefetchMap = {};
      }
    }

    const waitIfPaused = async () => {
      while (this.paused && !this.stoppedByUser) {
        emitProgress();
        await new Promise<void>((resolve) => {
          this.pauseWaiters.push(resolve);
        });
      }
    };

    const workerLoop = async () => {
      while (!this.stoppedByUser) {
        await waitIfPaused();
        if (this.stoppedByUser) break;

        const nextTask = this.popNextReadyTask();
        if (!nextTask) {
          // Kiểm tra xem còn task đang chờ backoff retry không
          const earliest = this.getEarliestNotBefore();
          if (earliest === null) {
            break;
          }
          const waitMs = Math.max(earliest - Date.now(), 150);
          if (waitMs > 1500) {
            this.currentMst = `Tạm nghỉ ${Math.ceil(waitMs / 1000)}s để hạ tải cổng thuế...`;
            emitProgress();
          }
          try {
            await sleepWithAbort(Math.min(waitMs, 1000), signal);
          } catch {
            break;
          }
          continue;
        }

        this.currentMst = nextTask.mstChuan;
        callbacks.onTaskStart(nextTask.lookupKey);
        emitProgress();

        // 1. Kiểm tra IndexedDB Cache -> Kho Cloudflare D1 (586K+ DN) -> Kho DB MST dùng chung (/publicMstDirectory) -> Firestore cá nhân
        const d1Prefetched = d1PrefetchMap[nextTask.mstChuan];
        const staleD1Fallback =
          !bypassCache && d1Prefetched && isD1HitStale(d1Prefetched, settings)
            ? d1Prefetched
            : undefined;

        if (!bypassCache) {
          try {
            let cached = await getSmartCachedResult(
              nextTask.mstChuan,
              settings.provider,
              settings.cacheDays,
            );

            if (!cached && d1Prefetched && !staleD1Fallback) {
              cached = d1Prefetched.result;
              await saveCachedResult(nextTask.mstChuan, cached).catch(() => {});
            }

            if (!cached && !staleD1Fallback) {
              cached = await getPublicMstRecord(
                nextTask.mstChuan,
                settings.provider,
                settings.cacheDays,
              );
              if (cached) {
                await saveCachedResult(nextTask.mstChuan, cached).catch(() => {});
              }
            }

            if (!cached && !staleD1Fallback && cloudUserId) {
              cached = await getCloudCachedMst(
                cloudUserId,
                nextTask.mstChuan,
                settings.provider,
                settings.cacheDays,
              );
              if (cached) {
                await saveCachedResult(nextTask.mstChuan, cached).catch(() => {});
                if (cached.found) {
                  void savePublicMstRecord(cloudUserId, nextTask.mstChuan, cached);
                }
              }
            }

            if (cached) {
              this.cacheHits += 1;
              this.processedUnique += 1;
              if (cached.mucDoRuiRo === 'RUI_RO_CAO') {
                this.highRiskCount += 1;
              }
              callbacks.onTaskSuccess(nextTask.lookupKey, cached, true);
              emitProgress();
              continue;
            }
          } catch {
            // Bỏ qua lỗi đọc cache, tiến hành tra trực tuyến
          }
        }

        // 2. Gọi API tra cứu thực tế (VietQR + Esgoo trực tiếp hoặc GDT Worker)
        let networkCallMade = false;
        try {
          networkCallMade = true;
          const freshResult = await fetchTaxLookup({
            mst: nextTask.mstChuan,
            provider: settings.provider,
            entityType: nextTask.entityType,
            settings,
            signal,
          });
          const result =
            staleD1Fallback && freshResult.ok && freshResult.found
              ? mergeFreshResultWithD1Fallback(freshResult, staleD1Fallback)
              : freshResult;

          // Lưu kết quả vào IndexedDB Cache và đồng bộ lên Kho D1 + Firestore nếu đã đăng nhập
          try {
            await saveCachedResult(nextTask.mstChuan, result);
          } catch {
            // Không chặn luồng chính nếu trình duyệt hạn chế IndexedDB
          }
          if (result.ok && result.found) {
            queueBusinessSyncToD1(taxResultToD1SyncRow(result), settings);
          }
          if (cloudUserId && result.ok) {
            void saveCloudCachedMst(cloudUserId, nextTask.mstChuan, result).catch(() => {});
          }

          this.processedUnique += 1;
          if (result.mucDoRuiRo === 'RUI_RO_CAO') {
            this.highRiskCount += 1;
          }
          callbacks.onTaskSuccess(nextTask.lookupKey, result, false);
          emitProgress();
        } catch (err) {
          if (this.stoppedByUser || signal.aborted) {
            break;
          }

          const isRetryable = err instanceof TaxApiError ? err.retryable : false;
          const isRateLimit = err instanceof TaxApiError && err.httpStatus === 429;
          const isCaptchaFail = err instanceof TaxApiError && err.httpStatus === 422;
          const allowedRetries = isCaptchaFail ? 1 : MAX_RETRIES;

          if (isRetryable && nextTask.retryCount < allowedRetries) {
            const retryAfterMs = isRateLimit
              ? Math.min(((err.retryAfterSec || 30) + 2) * 1000, 65000)
              : isCaptchaFail
                ? 5000
                : (RETRY_BACKOFF_MS[nextTask.retryCount] ??
                    RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]);

            const resumeAt = Date.now() + retryAfterMs;

            // Chỉ giãn lịch toàn bộ hàng đợi nếu lỗi 429 ảnh hưởng toàn cục (cooldownScope === 'all')
            // Nếu chỉ riêng 1 mã CCCD chờ VietQR hồi quota -> đẩy riêng mã đó xuống cuối hàng đợi để các MST doanh nghiệp vẫn chạy qua Esgoo tức thì
            if (isRateLimit && err.cooldownScope !== 'task') {
              for (const queued of this.queue) {
                if (queued.notBefore < resumeAt) {
                  queued.notBefore = resumeAt;
                }
              }
            }

            // Đẩy xuống cuối hàng đợi kèm thời gian giãn cách
            this.queue.push({
              ...nextTask,
              retryCount: nextTask.retryCount + 1,
              notBefore: resumeAt,
            });
          } else if (staleD1Fallback) {
            // Cổng thuế tạm nghẽn sau khi thử lại -> dùng dự phòng bản ghi D1 sẵn có thay vì báo lỗi
            this.cacheHits += 1;
            this.processedUnique += 1;
            if (staleD1Fallback.result.mucDoRuiRo === 'RUI_RO_CAO') {
              this.highRiskCount += 1;
            }
            await saveCachedResult(nextTask.mstChuan, staleD1Fallback.result).catch(() => {});
            callbacks.onTaskSuccess(nextTask.lookupKey, staleD1Fallback.result, true);
            emitProgress();
          } else {
            this.errorCount += 1;
            this.processedUnique += 1;
            const message =
              err instanceof Error ? err.message : 'Lỗi không xác định khi tra cứu.';
            callbacks.onTaskError(nextTask.lookupKey, message);
            emitProgress();
          }
        }

        // 3. Áp dụng độ trễ an toàn giữa các lần gọi mạng
        if (networkCallMade && !this.stoppedByUser && this.queue.length > 0) {
          try {
            await sleepWithAbort(delayBetweenMs, signal);
          } catch {
            break;
          }
        }
      }
    };

    const workers = Array.from({ length: concurrency }, () => workerLoop());
    await Promise.all(workers);

    const wasStopped = this.stoppedByUser;
    this.running = false;
    this.paused = false;
    this.currentMst = '';
    this.abortController = null;

    emitProgress();
    callbacks.onComplete(wasStopped);
  }

  private popNextReadyTask(): QueueTask | null {
    const now = Date.now();
    const idx = this.queue.findIndex((t) => t.notBefore <= now);
    if (idx === -1) return null;
    const [task] = this.queue.splice(idx, 1);
    return task;
  }

  private getEarliestNotBefore(): number | null {
    if (this.queue.length === 0) return null;
    let earliest = this.queue[0].notBefore;
    for (let i = 1; i < this.queue.length; i++) {
      if (this.queue[i].notBefore < earliest) {
        earliest = this.queue[i].notBefore;
      }
    }
    return earliest;
  }
}
