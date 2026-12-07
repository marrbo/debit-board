// lib/dast/scanner.ts
import { Agent, fetch as undiciFetch } from "undici";

export interface DastFinding {
  ruleId: string;
  name: string;
  severity: "Crítica" | "Alta" | "Média" | "Baixa";
  reference: string;
  evidence: string;
  occurrences: number;
}

// Lista de exclusão para falsos positivos (Namespaces W3C, etc)
const NAMESPACE_EXCLUSIONS = [
  "http://www.w3.org/",
  "http://w3.org/",
  "http://schemas.xmlsoap.org/",
  "http://schemas.openxmlformats.org/",
  "http://purl.org/",
  "http://xmlns.jcp.org/",
  "http://java.sun.com/",
  "http://ns.adobe.com/",
  "http://www.apple.com/DTDs/",
  "http://schemas.microsoft.com/",
  "http://relaxng.org/",
  "http://docbook.org/",
  "http://docs.oasis-open.org/",
  "http://www.apache.org/licenses/",
  "http://www.ietf.org/rfc/",
  "http://www.rfc-editor.org/",
  "http://www.iana.org/assignments/",
  "http://example.com/",
  "http://example.org/",
  "http://example.net/",
];

// Regras adaptadas de PowerShell para Regex JavaScript
const RULES = [
  {
    id: "OWASP-A01",
    name: "Controle de Acesso Quebrado (rota admin sem guard)",
    severity: "Alta",
    ref: "OWASP A01:2021",
    pattern:
      /(path|route)\s*:\s*['"].*admin.*['"]\s*,\s*canActivate\s*:\s*\[\s*\]/i,
  },
  {
    id: "OWASP-A02",
    name: "Falha Criptográfica (HTTP sem TLS)",
    severity: "Média",
    ref: "OWASP A02:2021",
    pattern: /http:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:[/?#][^\s"'<>]*)?/gi,
    excludePrefixes: NAMESPACE_EXCLUSIONS,
  },
  {
    id: "OWASP-A03",
    name: "Injeção (eval / Function constructor)",
    severity: "Crítica",
    ref: "OWASP A03:2021",
    pattern: /\b(eval|Function)\s*\(/g,
  },
  {
    id: "OWASP-A05",
    name: "Angular bypassSecurityTrust",
    severity: "Crítica",
    ref: "OWASP A05:2021",
    pattern: /bypassSecurityTrust(Html|Script|Url|ResourceUrl|Style)/g,
  },
  {
    id: "OWASP-A07",
    name: "Senha em texto claro",
    severity: "Crítica",
    ref: "OWASP A07:2021",
    pattern: /(password|passwd|pwd)\s*[:=]\s*['"][^'"]{6,}['"]/gi,
  },
  {
    id: "OWASP-A08",
    name: "innerHTML sem sanitização",
    severity: "Alta",
    ref: "OWASP A08:2021",
    pattern: /\[innerHTML\]\s*=|\.innerHTML\s*=/g,
  },
  {
    id: "CWE-798",
    name: "Credenciais hardcoded",
    severity: "Crítica",
    ref: "CWE-798",
    pattern: /(password|passwd|pwd)\s*[:=]\s*['"][^'"]{8,}['"]/gi,
  },
  {
    id: "PCI-DSS",
    name: "Possível Número de cartão de crédito exposto",
    severity: "Crítica",
    ref: "PCI DSS v4.0",
    pattern: /\b(?:\d[ -]*?){13,16}\b/g,
  },
  {
    id: "PII-BR-CPF",
    name: "Possível CPF brasileiro exposto",
    severity: "Alta",
    ref: "LGPD",
    pattern: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g,
  },
  {
    id: "AWS-AK",
    name: "AWS Access Key ID",
    severity: "Crítica",
    ref: "CWE-798",
    pattern: /AKIA[0-9A-Z]{16}/g,
  },
  {
    id: "PEM",
    name: "Chave privada PEM",
    severity: "Crítica",
    ref: "CWE-798",
    pattern: /-----BEGIN (?:RSA|DSA|EC|OPENSSH)? PRIVATE KEY-----/g,
  },
  {
    id: "PKCE-STATIC",
    name: "PKCE CodeChallenge estático",
    severity: "Crítica",
    ref: "OWASP ASVS 10.4.6",
    pattern:
      /(code_challenge|codeChallenge)\s*[:=]\s*['"][a-zA-Z0-9\-_\.~]{20,}['"]/gi,
  },
];

export async function runDastScan(
  targetUrl: string,
  ignoreSsl: boolean = false,
): Promise<DastFinding[]> {
  let contentToScan = "";
  const findings: DastFinding[] = [];

  // Cria um agente customizado para ignorar SSL se solicitado
  const dispatcher = ignoreSsl
    ? new Agent({ connect: { rejectUnauthorized: false } })
    : undefined;

  try {
    // 1. Requisição Inicial
    const headers = { "User-Agent": "DebitBoard-DAST-Scanner/1.0" };

    const response = await undiciFetch(targetUrl, {
      headers,
      dispatcher,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} - ${response.statusText}`);
    }

    const htmlText = await response.text();

    // 2. Coleta automática de HTML e scripts referenciados
    const jsRegex = /src=["']([^"']*\.js)["']/gi;
    const jsFiles = new Set<string>();
    let match;
    while ((match = jsRegex.exec(htmlText)) !== null) {
      jsFiles.add(match[1]);
    }

    if (jsFiles.size > 0) {
      const fetchPromises = Array.from(jsFiles).map(async (jsPath) => {
        const fullUrl = new URL(jsPath, targetUrl).href;
        try {
          const jsRes = await undiciFetch(fullUrl, { headers, dispatcher });
          return await jsRes.text();
        } catch {
          return "";
        }
      });

      const jsContents = await Promise.all(fetchPromises);
      contentToScan = htmlText + "\n" + jsContents.join("\n");
    } else {
      contentToScan = htmlText;
    }

    // 3. Aplicar as Regras
    for (const rule of RULES) {
      let ruleMatches: RegExpExecArray | null;
      // Resetar o lastIndex para regex com flag /g
      rule.pattern.lastIndex = 0;

      let matchCount = 0;
      let firstValidMatch: RegExpExecArray | null = null;

      while ((ruleMatches = rule.pattern.exec(contentToScan)) !== null) {
        const matchedValue = ruleMatches[0];

        // Verifica se é um falso positivo (Namespace)
        if (rule.excludePrefixes) {
          const isExcluded = rule.excludePrefixes.some((prefix) =>
            matchedValue.startsWith(prefix),
          );
          if (isExcluded) continue;
        }

        matchCount++;
        if (!firstValidMatch) {
          firstValidMatch = ruleMatches;
        }
      }

      if (matchCount > 0 && firstValidMatch) {
        // 4. Extrair Contexto (Evidência)
        const mIdx = firstValidMatch.index;
        const mLen = firstValidMatch[0].length;
        const contextSize = 80;

        const startIdx = Math.max(0, mIdx - contextSize);
        const endIdx = Math.min(
          contentToScan.length,
          mIdx + mLen + contextSize,
        );

        const before = contentToScan
          .substring(startIdx, mIdx)
          .replace(/\s+/g, " ")
          .trim();
        const matched = firstValidMatch[0].replace(/\s+/g, " ").trim();
        const after = contentToScan
          .substring(mIdx + mLen, endIdx)
          .replace(/\s+/g, " ")
          .trim();

        findings.push({
          ruleId: rule.id,
          name: rule.name,
          severity: rule.severity as any,
          reference: rule.ref,
          occurrences: matchCount,
          evidence: `...${before} [[${matched}]] ${after}...`,
        });
      }
    }

    return findings;
  } catch (error: any) {
    const cause = error.cause?.code || error.cause?.message || error.message;
    throw new Error(`Falha de conexão: ${cause}`);
  }
}
