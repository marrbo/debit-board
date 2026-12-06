// hooks/useTeams.ts
"use client";

import { useEffect, useState, useRef } from "react";
import { useTeam } from "@/hooks/useLocalSettings";
import { getTeam } from "@/lib/local-settings";
import type { TeamOption } from "@/components/TeamSelector";

export function useTeams() {
  const [, setTeamId] = useTeam();
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [loaded, setLoaded] = useState(false);

  // 🔥 FIX: Usar useRef para não depender da referência da função
  const setTeamIdRef = useRef(setTeamId);
  useEffect(() => {
    setTeamIdRef.current = setTeamId;
  }, [setTeamId]);

  useEffect(() => {
    let cancelled = false;

    fetch("/api/teams")
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const list: TeamOption[] = json.data || [];
        setTeams(list);

        if (!getTeam() && list.length > 0) {
          const global = list.find((t) => t.isGlobal);
          const others = list.filter((t) => !t.isGlobal);
          const fallback =
            others.length === 1 ? others[0]._id : global?._id || list[0]._id;

          // Usa a referência guardada
          setTeamIdRef.current(fallback);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setTeams([]);
        setLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return { teams, loaded };
}
