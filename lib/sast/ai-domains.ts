import type { AiSastDomain, PatternSeverity } from "@/types/IVulnerabilityPattern";

export interface AiSastDomainSpec {
  domain: AiSastDomain;
  label: string;
  category: string;
  owaspTop10: string[];
  cweFocus: string[];
  complianceTags: string[];
  legacyDbIds: string[];
  preFilterRegex: RegExp;
  preFilterSource: string;
  systemPrompt: string;
  defaultSeverity: PatternSeverity;
  defaultScore: number;
  defaultSlaHours: number;
}

export const AI_SAST_DOMAINS: Record<AiSastDomain, AiSastDomainSpec> = {
  injection_access: {
    domain: "injection_access",
    label: "Injection & Data Access",
    category: "Injeção SQL",
    owaspTop10: ["A03:2021-Injection", "A01:2021-Broken_Access_Control"],
    cweFocus: ["CWE-89", "CWE-78", "CWE-22", "CWE-90", "CWE-943"],
    complianceTags: ["OWASP-ASVS-5.3", "ISO-27001-A.8.28"],
    legacyDbIds: [
      "DB-INJ-001",
      "DB-INJ-002",
      "DB-INJ-003",
      "DB-INJ-004",
      "DB-CMD-001",
      "DB-CMD-002",
      "DB-CMD-003",
      "DB-CMD-004",
      "DB-PATH-001",
      "DB-PATH-002",
      "DB-PATH-003",
    ],
    preFilterSource:
      "(\\b(SELECT|UPDATE|DELETE|INSERT)\\b.*(\\+|\\$\\{|String\\.Format)|Process\\.Start|Runtime\\.getRuntime\\(\\)\\.exec|os\\.system|subprocess\\.(call|Popen)|child_process|File\\.ReadAllText|new File\\(|\\.\\.\\/)",
    preFilterRegex:
      /(\b(SELECT|UPDATE|DELETE|INSERT)\b.*(\+|\$\{|String\.Format)|Process\.Start|Runtime\.getRuntime\(\)\.exec|os\.system|subprocess\.(call|Popen)|child_process|File\.ReadAllText|new File\(|\.\.\/)/i,
    systemPrompt:
      "Você é um auditor SAST especialista em Injection & Data Access (SQLi CWE-89, Command Injection CWE-78, Path Traversal CWE-22, NoSQL/LDAP Injection). Analise apenas trechos com fluxo real de entrada não confiável para sink perigoso. Descarte código parametrizado (PreparedStatement, SqlParameter, Prisma, subprocess com shell=False). Exija snippet literal exato do arquivo.",
    defaultSeverity: "critical",
    defaultScore: 9.8,
    defaultSlaHours: 72,
  },
  auth_access_control: {
    domain: "auth_access_control",
    label: "Auth & Access Control",
    category: "Broken Access Control",
    owaspTop10: ["A01:2021-Broken_Access_Control", "A07:2021-Identification_and_Authentication_Failures"],
    cweFocus: ["CWE-306", "CWE-287", "CWE-639", "CWE-798", "CWE-862"],
    complianceTags: ["ISO-27001-A.8.3", "OWASP-ASVS-4.1", "CNCF-Zero-Trust"],
    legacyDbIds: ["DB-ACC-001", "DB-ACC-002", "DB-ACC-003", "DB-ACC-004"],
    preFilterSource:
      "(AllowAnonymous|bypass_auth|debug_admin|master_bypass|backdoor|WebMethod|ServiceContract|@RestController|@RequestMapping|tenantId|authorize)",
    preFilterRegex:
      /(AllowAnonymous|bypass_auth|debug_admin|master_bypass|backdoor|WebMethod|ServiceContract|@RestController|@RequestMapping|tenantId|authorize)/i,
    systemPrompt:
      "Você é um auditor SAST especialista em Auth & Access Control (CWE-306, CWE-862, IDOR CWE-639, isolamento multi-tenant por tenantId, backdoors CWE-798). Verifique endpoints sem autenticação/autorização, ausência de filtro por tenantId e bypasses de sessão/JWT.",
    defaultSeverity: "high",
    defaultScore: 8.5,
    defaultSlaHours: 168,
  },
  crypto_secrets_fips: {
    domain: "crypto_secrets_fips",
    label: "Crypto, Secrets & FIPS 140-3",
    category: "Criptografia Fraca",
    owaspTop10: ["A02:2021-Cryptographic_Failures", "A05:2021-Security_Misconfiguration"],
    cweFocus: ["CWE-327", "CWE-798", "CWE-295", "CWE-328", "CWE-338"],
    complianceTags: ["FIPS-140-3", "ISO-27001-A.8.24", "CNCF-Secrets"],
    legacyDbIds: [
      "DB-SEC-001",
      "DB-SEC-002",
      "DB-SEC-003",
      "DB-SEC-004",
      "DB-SEC-005",
      "DB-CRY-001",
      "DB-CRY-002",
      "DB-CRY-003",
      "DB-CRY-004",
      "DB-CRY-005",
      "DB-CFG-007",
      "DB-CFG-008",
    ],
    preFilterSource:
      "(MD5|SHA1|SHA-1|DESCryptoServiceProvider|TripleDES|BEGIN (RSA |EC )?PRIVATE KEY|Bearer\\s+eyJ|(password|pwd|secret|api_key|apikey|access_token)\\s*=\\s*[\"'][^\"']+[\"']|rejectUnauthorized\\s*:\\s*false|CertificateValidationCallback)",
    preFilterRegex:
      /(MD5|SHA1|SHA-1|DESCryptoServiceProvider|TripleDES|BEGIN (RSA |EC )?PRIVATE KEY|Bearer\s+eyJ|(password|pwd|secret|api_key|apikey|access_token)\s*=\s*["'][^"']+["']|rejectUnauthorized\s*:\s*false|CertificateValidationCallback)/i,
    systemPrompt:
      "Você é um auditor SAST especialista em Criptografia, Segredos e conformidade FIPS 140-3 (CWE-327, CWE-798, CWE-295). Sinalize algoritmos não-FIPS (MD5, SHA-1, DES, 3DES, RC4), chaves/tokens hardcoded e validação TLS desabilitada. Ignore placeholders vazios ou leitura de process.env/KeyVault.",
    defaultSeverity: "high",
    defaultScore: 8.2,
    defaultSlaHours: 72,
  },
  ssrf_deserialization_xss: {
    domain: "ssrf_deserialization_xss",
    label: "SSRF, Deserialization & XSS",
    category: "Deserialização Insegura",
    owaspTop10: [
      "A10:2021-Server-Side_Request_Forgery",
      "A08:2021-Software_and_Data_Integrity_Failures",
      "A03:2021-Injection",
    ],
    cweFocus: ["CWE-918", "CWE-502", "CWE-79", "CWE-352"],
    complianceTags: ["OWASP-ASVS-5.2", "ISO-27001-A.8.28"],
    legacyDbIds: [
      "DB-SSRF-001",
      "DB-SSRF-002",
      "DB-SSRF-003",
      "DB-DES-001",
      "DB-DES-002",
      "DB-DES-003",
      "DB-DES-004",
      "DB-DES-005",
      "DB-XSS-001",
      "DB-XSS-002",
      "DB-XSS-003",
      "DB-XSS-004",
    ],
    preFilterSource:
      "(BinaryFormatter|ObjectInputStream|pickle\\.loads|yaml\\.load\\(|unserialize\\(|dangerouslySetInnerHTML|innerHTML\\s*=|document\\.write\\(|Html\\.Raw\\(|(GetAsync|PostAsync|requests\\.get|file_get_contents)\\()",
    preFilterRegex:
      /(BinaryFormatter|ObjectInputStream|pickle\.loads|yaml\.load\(|unserialize\(|dangerouslySetInnerHTML|innerHTML\s*=|document\.write\(|Html\.Raw\(|(GetAsync|PostAsync|requests\.get|file_get_contents)\()/i,
    systemPrompt:
      "Você é um auditor SAST especialista em SSRF (CWE-918), Desserialização Insegura (CWE-502) e XSS (CWE-79). Descarte casos protegidos por DOMPurify, yaml.safe_load, allowed_classes=false ou allowlist explícita de hosts.",
    defaultSeverity: "critical",
    defaultScore: 9.1,
    defaultSlaHours: 72,
  },
  supply_chain_iac_cves: {
    domain: "supply_chain_iac_cves",
    label: "Supply Chain, IaC & CVEs",
    category: "Configuração Incorreta",
    owaspTop10: [
      "A06:2021-Vulnerable_and_Outdated_Components",
      "A05:2021-Security_Misconfiguration",
      "A08:2021-Software_and_Data_Integrity_Failures",
    ],
    cweFocus: ["CWE-1104", "CWE-250", "CWE-346", "CWE-489", "CWE-200"],
    complianceTags: ["CNCF-Cloud-Native-Security", "ISO-27001-A.8.20", "SLSA-L2"],
    legacyDbIds: [
      "DB-CFG-001",
      "DB-CFG-002",
      "DB-CFG-003",
      "DB-CFG-004",
      "DB-CFG-005",
      "DB-CFG-006",
    ],
    preFilterSource:
      "(package\\.json|package-lock\\.json|csproj|pom\\.xml|requirements\\.txt|Dockerfile|docker-compose|\\.ya?ml|AllowAnyOrigin|DEBUG\\s*=\\s*True|privileged:\\s*true|runAsRoot|0\\.0\\.0\\.0|CVE-\\d{4}-\\d+)",
    preFilterRegex:
      /(package\.json|package-lock\.json|csproj|pom\.xml|requirements\.txt|Dockerfile|docker-compose|\.ya?ml|AllowAnyOrigin|DEBUG\s*=\s*True|privileged:\s*true|runAsRoot|0\.0\.0\.0|CVE-\d{4}-\d+)/i,
    systemPrompt:
      "Você é um auditor SAST/IaC/SCA especialista em Supply Chain, Kubernetes/CNCF, Docker, dependências vulneráveis (OSV/NVD/GHSA/Google Advisories) e misconfigurações. Verifique privilégios excessivos em containers, CORS wildcard, Debug ativo e dependências com CVEs conhecidas.",
    defaultSeverity: "high",
    defaultScore: 7.8,
    defaultSlaHours: 240,
  },
};

export const AI_SAST_DOMAIN_LIST: AiSastDomainSpec[] = Object.values(AI_SAST_DOMAINS);

export function getAiSastDomainSpec(domain: AiSastDomain): AiSastDomainSpec {
  return AI_SAST_DOMAINS[domain];
}
