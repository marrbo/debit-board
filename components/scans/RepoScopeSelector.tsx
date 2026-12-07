"use client";

import { useEffect, useMemo, useState } from "react";
import { FolderGit2, GitBranch, Layers } from "lucide-react";

export interface TeamScopeOption {
  _id: string;
  name: string;
  isGlobal?: boolean;
  projectIds?: string[];
}

export interface ProjectScopeOption {
  _id: string;
  name: string;
  teamId?: string | null;
}

export interface RepositoryScopeOption {
  _id: string;
  name: string;
  projectId: string;
  scanTargetBaseUrl?: string | null;
  dastIgnoreSsl?: boolean;
  project?: {
    _id?: string;
    name?: string;
    teamId?: string | null;
  };
  team?: {
    _id?: string;
    name?: string;
  };
}

export interface RepoScopeSelection {
  teamId: string;
  teamName: string | null;
  projectId: string;
  projectName: string | null;
  repositoryId: string;
  repositoryName: string | null;
  repository: RepositoryScopeOption | null;
}

interface RepoScopeSelectorProps {
  value?: {
    teamId?: string;
    projectId?: string;
    repositoryId?: string;
  };
  onChange: (selection: RepoScopeSelection) => void;
  disabled?: boolean;
  showDastHint?: boolean;
  repositoryPlaceholder?: string;
  reloadKey?: number;
}

export default function RepoScopeSelector({
  value,
  onChange,
  disabled = false,
  showDastHint = false,
  repositoryPlaceholder = "Todos os repositórios",
  reloadKey = 0,
}: RepoScopeSelectorProps) {
  const [teams, setTeams] = useState<TeamScopeOption[]>([]);
  const [projects, setProjects] = useState<ProjectScopeOption[]>([]);
  const [repositories, setRepositories] = useState<RepositoryScopeOption[]>(
    [],
  );
  const [loadedKey, setLoadedKey] = useState(-1);
  const loading = loadedKey !== reloadKey;

  const selectedTeamId = value?.teamId ?? "";
  const selectedProjectId = value?.projectId ?? "";
  const selectedRepositoryId = value?.repositoryId ?? "";

  useEffect(() => {
    let cancelled = false;

    const safeJson = async (url: string) => {
      try {
        const res = await fetch(url);
        if (!res.ok) return [];
        const json = await res.json();
        return Array.isArray(json)
          ? json
          : Array.isArray(json?.data)
            ? json.data
            : [];
      } catch {
        return [];
      }
    };

    Promise.all([
      safeJson("/api/teams?all=true"),
      safeJson("/api/projects?all=true"),
      safeJson("/api/repositories?all=true"),
    ])
      .then(([teamList, projectList, repoList]) => {
        if (cancelled) return;
        setTeams(teamList);
        setProjects(projectList);
        setRepositories(repoList);
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(reloadKey);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const activeTeam = useMemo(
    () => teams.find((t) => t._id === selectedTeamId) ?? null,
    [teams, selectedTeamId],
  );

  const filteredProjects = useMemo(() => {
    if (!selectedTeamId || activeTeam?.isGlobal) return projects;
    const teamProjSet = new Set(
      (activeTeam?.projectIds || []).map((id) => String(id)),
    );
    return projects.filter(
      (p) => String(p.teamId || "") === selectedTeamId || teamProjSet.has(p._id),
    );
  }, [projects, selectedTeamId, activeTeam]);

  const filteredRepositories = useMemo(() => {
    if (selectedProjectId) {
      return repositories.filter(
        (r) => String(r.projectId || r.project?._id || "") === selectedProjectId,
      );
    }
    if (selectedTeamId && !activeTeam?.isGlobal) {
      const allowedProjectIds = new Set(filteredProjects.map((p) => p._id));
      return repositories.filter((r) =>
        allowedProjectIds.has(String(r.projectId || r.project?._id || "")),
      );
    }
    return repositories;
  }, [
    repositories,
    selectedProjectId,
    selectedTeamId,
    activeTeam,
    filteredProjects,
  ]);

  const emitSelection = (
    nextTeamId: string,
    nextProjectId: string,
    nextRepositoryId: string,
  ) => {
    const repo =
      repositories.find((r) => r._id === nextRepositoryId) ?? null;
    const resolvedProjectId =
      nextProjectId || (repo ? String(repo.projectId || repo.project?._id || "") : "");
    const proj = projects.find((p) => p._id === resolvedProjectId) ?? null;
    const resolvedTeamId =
      nextTeamId ||
      (proj?.teamId ? String(proj.teamId) : "") ||
      (repo?.team?._id ? String(repo.team._id) : "");
    const team = teams.find((t) => t._id === resolvedTeamId) ?? null;

    onChange({
      teamId: resolvedTeamId,
      teamName: team?.name ?? repo?.team?.name ?? null,
      projectId: resolvedProjectId,
      projectName: proj?.name ?? repo?.project?.name ?? null,
      repositoryId: repo?._id ?? nextRepositoryId,
      repositoryName: repo?.name ?? null,
      repository: repo,
    });
  };

  const handleTeamChange = (nextTeamId: string) => {
    emitSelection(nextTeamId, "", "");
  };

  const handleProjectChange = (nextProjectId: string) => {
    const proj = projects.find((p) => p._id === nextProjectId) ?? null;
    const nextTeamId = proj?.teamId ? String(proj.teamId) : selectedTeamId;
    emitSelection(nextTeamId, nextProjectId, "");
  };

  const handleRepositoryChange = (nextRepoId: string) => {
    const repo = repositories.find((r) => r._id === nextRepoId) ?? null;
    const nextProjectId = repo
      ? String(repo.projectId || repo.project?._id || selectedProjectId)
      : selectedProjectId;
    const proj = projects.find((p) => p._id === nextProjectId) ?? null;
    const nextTeamId = proj?.teamId
      ? String(proj.teamId)
      : repo?.team?._id
        ? String(repo.team._id)
        : selectedTeamId;
    emitSelection(nextTeamId, nextProjectId, nextRepoId);
  };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label
          htmlFor="scope-team-select"
          className="flex items-center gap-1.5 text-xs font-medium text-heading mb-1"
        >
          <Layers className="w-3.5 h-3.5 text-muted" />
          Time
        </label>
        <select
          id="scope-team-select"
          aria-label="Time"
          value={selectedTeamId}
          onChange={(e) => handleTeamChange(e.target.value)}
          disabled={disabled || loading}
          className="w-full bg-page border border-default rounded-lg px-2.5 py-2 text-xs text-heading focus:outline-none focus:border-brand disabled:opacity-50"
        >
          <option value="">Todos os times</option>
          {teams.map((t) => (
            <option key={t._id} value={t._id}>
              {t.isGlobal ? `${t.name} (Global)` : t.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label
          htmlFor="scope-project-select"
          className="flex items-center gap-1.5 text-xs font-medium text-heading mb-1"
        >
          <FolderGit2 className="w-3.5 h-3.5 text-muted" />
          Projeto
        </label>
        <select
          id="scope-project-select"
          aria-label="Projeto"
          value={selectedProjectId}
          onChange={(e) => handleProjectChange(e.target.value)}
          disabled={disabled || loading}
          className="w-full bg-page border border-default rounded-lg px-2.5 py-2 text-xs text-heading focus:outline-none focus:border-brand disabled:opacity-50"
        >
          <option value="">Todos os projetos</option>
          {filteredProjects.map((p) => (
            <option key={p._id} value={p._id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label
          htmlFor="scope-repository-select"
          className="flex items-center gap-1.5 text-xs font-medium text-heading mb-1"
        >
          <GitBranch className="w-3.5 h-3.5 text-muted" />
          Repositório
        </label>
        <select
          id="scope-repository-select"
          aria-label="Repositório"
          value={selectedRepositoryId}
          onChange={(e) => handleRepositoryChange(e.target.value)}
          disabled={disabled || loading}
          className="w-full bg-page border border-default rounded-lg px-2.5 py-2 text-xs text-heading focus:outline-none focus:border-brand disabled:opacity-50"
        >
          <option value="">{repositoryPlaceholder}</option>
          {filteredRepositories.map((r) => (
            <option key={r._id} value={r._id}>
              {showDastHint && r.scanTargetBaseUrl
                ? `${r.name} · URL configurada`
                : r.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
