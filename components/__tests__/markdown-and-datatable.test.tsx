import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import MarkdownEditor from "@/components/MarkdownEditor";
import WikiEditor from "@/app/wiki/[...slug]/_WikiEditor";
import { DataTable } from "@/components/DataTable";
import { projectColumns } from "@/components/dashboard/projectColumns";

const mockPush = vi.fn();
const mockRefresh = vi.fn();
const mockBack = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    refresh: mockRefresh,
    back: mockBack,
  }),
}));

describe("MarkdownRenderer", () => {
  it("renderiza headings, listas GFM, tabelas, código e sanitiza XSS", () => {
    const md = [
      "# Título Principal",
      "",
      "Texto com **negrito**, `inlineCode` e [link externo](https://example.com) e [link wiki](/wiki/index).",
      "",
      "- Item A",
      "- [x] Tarefa concluída",
      "",
      "| Col1 | Col2 |",
      "| --- | --- |",
      "| Val1 | Val2 |",
      "",
      "```ts",
      "const answer = 42;",
      "```",
      "",
      "```",
      "bloco sem linguagem",
      "```",
      "",
      "<script>alert('xss')</script>",
    ].join("\n");

    const { container } = render(<MarkdownRenderer content={md} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Título Principal" }),
    ).toBeInTheDocument();
    expect(screen.getByText("inlineCode").tagName).toBe("CODE");
    expect(screen.getByText("Item A")).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeChecked();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByText("Val1")).toBeInTheDocument();
    expect(screen.getByText("bloco sem linguagem")).toBeInTheDocument();
    expect(container.textContent).toContain("const");
    expect(container.textContent).toContain("42");

    const externalLink = screen.getByRole("link", { name: "link externo" });
    expect(externalLink).toHaveAttribute("target", "_blank");
    expect(externalLink).toHaveAttribute("rel", "noopener noreferrer");

    const internalLink = screen.getByRole("link", { name: "link wiki" });
    expect(internalLink).not.toHaveAttribute("target");

    expect(container.querySelector("script")).toBeNull();
  });

  it("retorna null quando content está vazio", () => {
    const { container } = render(<MarkdownRenderer content="" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("MarkdownEditor e WikiEditor", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    mockPush.mockReset();
    mockRefresh.mockReset();
    mockBack.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("permite editar markdown e atualizar preview em tempo real", async () => {
    const user = userEvent.setup();

    function Wrapper() {
      const [val, setVal] = useState("# Inicial");
      return <MarkdownEditor value={val} onChange={setVal} />;
    }

    render(<Wrapper />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Inicial" }),
    ).toBeInTheDocument();

    const textarea = screen.getByLabelText("Editor Markdown");
    await user.clear(textarea);
    await user.type(textarea, "## Subtítulo");

    expect(
      screen.getByRole("heading", { level: 2, name: "Subtítulo" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Inserir tabela" }));
    expect(screen.getByRole("table")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Preview/i }));
    expect(screen.queryByLabelText("Editor Markdown")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Subtítulo" }),
    ).toBeInTheDocument();
  });

  it("salva conteúdo da Wiki via PUT /api/wiki/<slug>", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WikiEditor slug="TEMP/teste" initialContent="# Teste" />);

    const textarea = screen.getByLabelText("Editor Markdown");
    await user.type(textarea, "\n\nNovo parágrafo");

    await user.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/wiki/TEMP/teste",
        expect.objectContaining({
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "# Teste\n\nNovo parágrafo" }),
        }),
      );
    });
    expect(mockPush).toHaveBeenCalledWith("/wiki/TEMP/teste");
    expect(mockRefresh).toHaveBeenCalled();
  });
});

describe("DataTable (Dashboard DataGrid)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("busca dados do endpoint /api/dashboard com parâmetros e renderiza linhas com extraData", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          {
            _id: "proj-1",
            name: "API-Pagamentos",
            description: "Serviço core",
            syncDate: new Date().toISOString(),
          },
        ],
        total: 1,
        page: 1,
        limit: 5,
        totalPages: 1,
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <DataTable
        endpoint="/api/dashboard"
        columns={projectColumns}
        defaultSort={{ field: "name", order: "asc" }}
        defaultLimit={5}
        teamId="all"
        range="30d"
        searchDbqlId="severity:critical"
        extraData={{
          "API-Pagamentos": {
            severity: { critical: 3, high: 2, medium: 1, low: 0 },
          },
        }}
      />,
    );

    expect(await screen.findByText("API-Pagamentos")).toBeInTheDocument();
    expect(screen.getByText("Serviço core")).toBeInTheDocument();
    expect(screen.getByTitle("Critical: 3")).toHaveTextContent("3");

    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain("/api/dashboard");
    expect(calledUrl).toContain("page=1");
    expect(calledUrl).toContain("limit=5");
    expect(calledUrl).toContain("teamId=all");
    expect(calledUrl).toContain("range=30d");
    expect(calledUrl).toContain("sort=name");
    expect(calledUrl).toContain("order=asc");
    expect(calledUrl).toContain("q=severity%3Acritical");
  });

  it("encaminha rangeFrom e rangeTo quando modo custom é usado", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [], total: 0 }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <DataTable
        endpoint="/api/dashboard"
        columns={projectColumns}
        rangeFrom="2026-09-01T00:00:00.000Z"
        rangeTo="2026-09-30T23:59:59.000Z"
      />,
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain("from=2026-09-01T00%3A00%3A00.000Z");
    expect(calledUrl).toContain("to=2026-09-30T23%3A59%3A59.000Z");
  });

  it("renderiza dados locais sem fazer fetch quando localData é informado", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(
      <DataTable
        data={[{ _id: "1", name: "Projeto Local" }]}
        columns={[{ key: "name", label: "Projeto" }]}
      />,
    );

    expect(await screen.findByText("Projeto Local")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
