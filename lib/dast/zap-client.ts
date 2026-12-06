// lib/dast/zap-client.ts
import http from "node:http";
import https from "node:https";

export interface ZapAlert {
  name: string;
  risk: "High" | "Medium" | "Low" | "Informational";
  confidence: string;
  cweid: string;
  url: string;
  evidence: string;
  description: string;
  solution: string;
  reference: string;
  param?: string;
  attack?: string;
}

export function normalizeZapUrl(rawUrl?: string | null): string {
  const containerDefault =
    process.env.ZAP_URL ||
    (process.env.RUNNING_IN_CONTAINER === "true"
      ? "http://debitboard-zap:8090"
      : "http://localhost:8090");

  const trimmed = (rawUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) return containerDefault.replace(/\/+$/, "");

  if (process.env.RUNNING_IN_CONTAINER === "true") {
    try {
      const parsed = new URL(trimmed);
      if (
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "::1"
      ) {
        return containerDefault.replace(/\/+$/, "");
      }
    } catch {
      return containerDefault.replace(/\/+$/, "");
    }
  }
  return trimmed;
}

export function resolveZapConfig(): { baseUrl: string; apiKey: string } {
  const baseUrl = normalizeZapUrl(process.env.ZAP_URL);
  const apiKey = process.env.ZAP_API_KEY || "debitboard-zap-secret-key";

  console.log(
    `[ZAP] Configuração resolvida: baseUrl=${baseUrl}, apiKey=${apiKey}`,
  );

  return { baseUrl, apiKey };
}

export type ZapProgressCallback = (
  pct: number,
  message: string,
) => Promise<void> | void;

export class ZapClient {
  private baseUrl: string;
  private apiKey: string;

  constructor(baseUrl?: string, apiKey?: string) {
    const resolved = resolveZapConfig();
    this.baseUrl = normalizeZapUrl(baseUrl || resolved.baseUrl);
    this.apiKey = apiKey || resolved.apiKey;
  }

  private async callOnce(
    endpoint: string,
    params: Record<string, string>,
    timeoutMs: number,
  ): Promise<any> {
    const searchParams = new URLSearchParams({
      ...params,
      apikey: this.apiKey,
    });
    const fullUrl = new URL(
      `${this.baseUrl}${endpoint}?${searchParams.toString()}`,
    );
    const transport = fullUrl.protocol === "https:" ? https : http;

    return new Promise((resolve, reject) => {
      const req = transport.request(
        {
          hostname: fullUrl.hostname,
          port: fullUrl.port || (fullUrl.protocol === "https:" ? 443 : 80),
          path: fullUrl.pathname + fullUrl.search,
          method: "GET",
          family: 4,
          agent: false,
          headers: { Connection: "close", Accept: "application/json" },
        },
        (res) => {
          let bodyText = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            bodyText += chunk;
          });
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              reject(
                new Error(
                  `ZAP API Error: ${status} ${res.statusMessage ?? ""}${bodyText ? ` - ${bodyText.slice(0, 300)}` : ""}`,
                ),
              );
              return;
            }
            if (!bodyText) {
              resolve({});
              return;
            }
            try {
              resolve(JSON.parse(bodyText));
            } catch {
              reject(
                new Error(
                  `Resposta inválida (não-JSON) do OWASP ZAP em ${endpoint}`,
                ),
              );
            }
          });
        },
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(
          new Error(
            `Timeout após ${Math.round(timeoutMs / 1000)}s ao comunicar com OWASP ZAP (${this.baseUrl}${endpoint})`,
          ),
        );
      });

      req.on("error", (err: any) => {
        reject(
          new Error(
            `Falha de rede ao comunicar com OWASP ZAP (${this.baseUrl}${endpoint}): ${err?.code || err?.message || String(err)}`,
          ),
        );
      });

      req.end();
    });
  }

  private async call(
    endpoint: string,
    params: Record<string, string> = {},
    timeoutMs = 45000,
  ): Promise<any> {
    const MAX_CALL_RETRIES = 3;
    for (let attempt = 1; attempt <= MAX_CALL_RETRIES; attempt++) {
      try {
        return await this.callOnce(endpoint, params, timeoutMs);
      } catch (err: any) {
        const msg = String(err?.message || err || "");
        const isTransient =
          /ECONNRESET|socket hang up|ECONNREFUSED|ETIMEDOUT|Falha de rede/i.test(
            msg,
          );
        if (!isTransient || attempt >= MAX_CALL_RETRIES) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }

  private async fetchAlertsPaginated(baseurl: string): Promise<ZapAlert[]> {
    const pageSize = 200;
    const allAlerts: ZapAlert[] = [];
    let start = 0;

    while (true) {
      const res = await this.call(
        "/JSON/core/view/alerts",
        {
          baseurl,
          start: String(start),
          count: String(pageSize),
        },
        60000,
      );
      const page = Array.isArray(res?.alerts) ? (res.alerts as ZapAlert[]) : [];
      if (page.length === 0) break;
      allAlerts.push(...page);
      if (page.length < pageSize) break;
      start += page.length;
    }

    return allAlerts;
  }

  async ensureAvailable(): Promise<string> {
    try {
      const res = await this.call("/JSON/core/view/version", {}, 5000);
      return String(res?.version || "unknown");
    } catch (err: any) {
      const detail = err?.cause?.code || err?.message || String(err);
      throw new Error(
        `OWASP ZAP indisponível em ${this.baseUrl} (${detail}). Verifique se o container debitboard-zap está ativo na porta 8090.`,
      );
    }
  }

  /**
   * Executa um scan DAST completo no OWASP ZAP sem exigir classificação prévia do alvo:
   *  1. Seed da URL alvo na árvore de sites (`/JSON/core/action/accessUrl`)
   *  2. Spider tradicional (HTML/links/API)
   *  3. AJAX Spider (best-effort para SPAs/Angular/React sem bloquear caso headless falhe)
   *  4. Espera a fila de Passive Scan (`/JSON/pscan/view/recordsToScan`)
   *  5. Active Scan (`/JSON/ascan/action/scan`) para testes ativos automáticos
   *  6. Coleta de todos os alertas (`/JSON/core/view/alerts`)
   */
  async runFullScan(
    targetUrl: string,
    ignoreSsl = false,
    onProgress?: ZapProgressCallback,
  ): Promise<ZapAlert[]> {
    await this.ensureAvailable();
    await onProgress?.(10, "Conectado ao OWASP ZAP. Acessando URL alvo...");

    // OWASP ZAP (zaproxy:stable) já aceita certificados SSL/TLS self-signed por padrão.
    void ignoreSsl;

    // 0. Exclui rotas estáticas (/_next/*, chunks, assets) do Active Scan e calibra threads/delay
    const staticExcludeRegexes = [
      "^https?://[^/]+/_next(?:/.*)?$",
      "^https?://[^/]+/static(?:/.*)?$",
      ".*\\.(?:css|js|mjs|map|png|jpe?g|gif|svg|ico|woff2?|ttf|eot)(?:\\?.*)?$",
    ];
    for (const regex of staticExcludeRegexes) {
      await this.call("/JSON/ascan/action/excludeFromScan", { regex }).catch(
        () => {},
      );
      await this.call("/JSON/spider/action/excludeFromScan", { regex }).catch(
        () => {},
      );
    }

    const isExternalOrTunnel =
      /ngrok|trycloudflare|loca\.lt|serveo/i.test(targetUrl) ||
      (!targetUrl.includes("localhost") &&
        !targetUrl.includes("127.0.0.1") &&
        !targetUrl.includes("host.docker.internal") &&
        !targetUrl.includes("debitboard-"));

    await this.call("/JSON/core/action/setOptionTimeoutInSecs", {
      Integer: "20",
    }).catch(() => {});
    await this.call("/JSON/ascan/action/setOptionThreadPerHost", {
      Integer: isExternalOrTunnel ? "2" : "4",
    }).catch(() => {});
    await this.call("/JSON/ascan/action/setOptionDelayInMs", {
      Integer: isExternalOrTunnel ? "150" : "50",
    }).catch(() => {});
    await this.call("/JSON/ascan/action/setOptionMaxScanDurationInMins", {
      Integer: "6",
    }).catch(() => {});

    // 1. Seed explícito da URL alvo na árvore de sites do ZAP
    try {
      await this.call(
        "/JSON/core/action/accessUrl",
        { url: targetUrl, followRedirects: "true" },
        25000,
      );
    } catch (err: any) {
      const msg = err?.message || String(err);
      if (
        /SSL peer shut down|EOFException|Remote host terminated|handshake|ECONNRESET/i.test(
          msg,
        )
      ) {
        await new Promise((r) => setTimeout(r, 1500));
        await this.call(
          "/JSON/core/action/accessUrl",
          { url: targetUrl, followRedirects: "true" },
          25000,
        ).catch(() => {
          throw new Error(
            `Não foi possível acessar ${targetUrl} a partir do OWASP ZAP (${msg}). Se a aplicação estiver rodando localmente fora do Docker, utilize http://host.docker.internal:<porta> ou o IP da máquina.`,
          );
        });
      } else {
        throw new Error(
          `Não foi possível acessar ${targetUrl} a partir do OWASP ZAP (${msg}). Se a aplicação estiver rodando localmente fora do Docker, utilize http://host.docker.internal:<porta> ou o IP da máquina.`,
        );
      }
    }

    // 2. Spider tradicional
    console.log(`[ZAP] Iniciando Spider em ${targetUrl}...`);
    await onProgress?.(20, "Executando Spider tradicional...");
    const spiderRes = await this.call("/JSON/spider/action/scan", {
      url: targetUrl,
      recurse: "true",
    });
    const spiderId = spiderRes?.scan;
    if (spiderId === undefined || spiderId === null || spiderId === "") {
      throw new Error(
        `OWASP ZAP não retornou ID de spider para ${targetUrl}. Verifique se a URL é acessível a partir do container ZAP.`,
      );
    }

    const maxSpiderMs = 5 * 60 * 1000;
    const spiderStartedAt = Date.now();
    let spiderProgress = 0;

    while (spiderProgress < 100) {
      if (Date.now() - spiderStartedAt > maxSpiderMs) {
        throw new Error(
          `Timeout no spider OWASP ZAP após 5 minutos (${targetUrl}).`,
        );
      }
      await new Promise((r) => setTimeout(r, 2000));
      const status = await this.call("/JSON/spider/view/status", {
        scanId: String(spiderId),
      });
      const parsed = Number.parseInt(String(status?.status ?? ""), 10);
      if (!Number.isFinite(parsed)) {
        throw new Error(
          `Status inválido retornado pelo spider ZAP: ${JSON.stringify(status)}`,
        );
      }
      spiderProgress = parsed;
      const overallPct = Math.min(45, 20 + Math.round(spiderProgress * 0.25));
      await onProgress?.(
        overallPct,
        `Spider tradicional (${spiderProgress}%)...`,
      );
    }

    // 3. AJAX Spider (best-effort para SPAs dinâmicas, limitado para evitar OOM/ECONNRESET)
    try {
      await onProgress?.(48, "Executando AJAX Spider (SPAs/JS)...");
      await this.call("/JSON/ajaxSpider/action/setOptionMaxDuration", {
        Integer: "1",
      }).catch(() => {});
      await this.call("/JSON/ajaxSpider/action/setOptionMaxCrawlDepth", {
        Integer: "3",
      }).catch(() => {});
      await this.call("/JSON/ajaxSpider/action/setOptionNumberOfBrowsers", {
        Integer: "1",
      }).catch(() => {});
      await this.call("/JSON/ajaxSpider/action/scan", {
        url: targetUrl,
        inScope: "false",
      });
      const ajaxStartedAt = Date.now();
      const maxAjaxMs = 25 * 1000;
      while (Date.now() - ajaxStartedAt < maxAjaxMs) {
        await new Promise((r) => setTimeout(r, 2000));
        const ajaxStatus = await this.call("/JSON/ajaxSpider/view/status");
        const state = String(ajaxStatus?.status || "").toLowerCase();
        if (state && state !== "running") break;
      }
      await this.call("/JSON/ajaxSpider/action/stop").catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
    } catch {
      await this.call("/JSON/ajaxSpider/action/stop").catch(() => {});
      // AJAX Spider é complementar (headless browser pode estar indisponível no container)
    }

    // 4. Passive Scan
    console.log("[ZAP] Spiders concluídos. Aguardando Passive Scan...");
    await onProgress?.(60, "Analisando alertas passivos...");

    const passiveStartedAt = Date.now();
    const maxPassiveMs = 2 * 60 * 1000;
    while (Date.now() - passiveStartedAt < maxPassiveMs) {
      const rec = await this.call("/JSON/pscan/view/recordsToScan").catch(
        () => null,
      );
      const remaining = Number.parseInt(String(rec?.recordsToScan ?? "0"), 10);
      if (!Number.isFinite(remaining) || remaining <= 0) break;
      await onProgress?.(
        65,
        `Passive Scan processando (${remaining} restantes)...`,
      );
      await new Promise((r) => setTimeout(r, 1500));
    }

    // 5. Active Scan (varredura ativa completa)
    try {
      await onProgress?.(70, "Iniciando Active Scan OWASP ZAP...");
      const ascanRes = await this.call("/JSON/ascan/action/scan", {
        url: targetUrl,
        recurse: "true",
        inScopeOnly: "false",
      });
      const ascanId = ascanRes?.scan;
      if (ascanId !== undefined && ascanId !== null && ascanId !== "") {
        const ascanStartedAt = Date.now();
        const maxAscanMs = 8 * 60 * 1000;
        let ascanProgress = 0;

        while (ascanProgress < 100) {
          if (Date.now() - ascanStartedAt > maxAscanMs) {
            await this.call("/JSON/ascan/action/stop", {
              scanId: String(ascanId),
            }).catch(() => {});
            break;
          }
          await new Promise((r) => setTimeout(r, 2500));
          const ascanStatus = await this.call("/JSON/ascan/view/status", {
            scanId: String(ascanId),
          }).catch(() => null);
          if (!ascanStatus) continue;
          const parsed = Number.parseInt(String(ascanStatus?.status ?? ""), 10);
          if (!Number.isFinite(parsed)) break;
          ascanProgress = parsed;
          const overallPct = Math.min(
            92,
            70 + Math.round(ascanProgress * 0.22),
          );
          await onProgress?.(overallPct, `Active Scan (${ascanProgress}%)...`);
        }
      }
    } catch (ascanErr) {
      // Mantém os alertas passivos caso Active Scan não seja aplicável ao alvo
      console.warn("[ZAP] Active Scan ignorado/parcial:", ascanErr);
    }

    await onProgress?.(95, "Coletando alertas do OWASP ZAP...");

    // 6. Coleta os alertas em lotes paginados para evitar timeout e picos de memória
    const alerts = await this.fetchAlertsPaginated(targetUrl);
    if (alerts.length > 0) return alerts;

    try {
      const origin = new URL(targetUrl).origin;
      if (origin && origin !== targetUrl) {
        return await this.fetchAlertsPaginated(origin);
      }
    } catch {
      // ignora URL inválida
    }

    return alerts;
  }

  /** Alias de compatibilidade para chamadas existentes. */
  async runBaselineScan(
    targetUrl: string,
    ignoreSsl = false,
    onProgress?: ZapProgressCallback,
  ): Promise<ZapAlert[]> {
    return this.runFullScan(targetUrl, ignoreSsl, onProgress);
  }
}
