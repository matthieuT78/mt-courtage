// hooks/useProfile.ts
import { useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabaseClient";

export type Profile = {
  id: string;
  email?: string | null;
  civility?: string | null;
  first_name: string | null;
  last_name: string | null;
  full_name: string | null;
  company_name?: string | null;
  phone: string | null;
  birth_date?: string | null;
  address_line1: string | null;
  address_line2: string | null;
  postal_code: string | null;
  city: string | null;
  country: string | null;
  billing_same_as_main?: boolean | null;
  billing_address_line1?: string | null;
  billing_address_line2?: string | null;
  billing_postal_code?: string | null;
  billing_city?: string | null;
  billing_country?: string | null;
  marketing_opt_in?: boolean | null;
  updated_at?: string | null;
};

const buildFullName = (first?: string | null, last?: string | null) =>
  [String(first || "").trim(), String(last || "").trim()].filter(Boolean).join(" ").trim() || null;

export function useProfile(userId: string | null) {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase || !userId) return;
    setLoading(true);
    setError(null);
    setOk(null);

    try {
      const { data, error } = await supabase.from("profiles").select("*").eq("id", userId).single();
      if (error) throw error;
      setProfile((data as any) || null);
    } catch (e: any) {
      setError(e?.message || "Impossible de charger le profil.");
      setProfile(null);
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, [userId]);

  // Retourne le message d'erreur (ou null si succès) en plus de poser le state
  // `error` interne — certains appelants (mon-compte) ignorent ce retour et se
  // fient au state comme avant ; d'autres (l'assistant de mise en route) ont
  // besoin de savoir de façon synchrone si l'upsert a échoué pour ne pas passer
  // à l'étape suivante avec un profil jamais réellement enregistré.
  const save = useCallback(
    async (patch: Partial<Profile>): Promise<string | null> => {
      if (!supabase || !userId) return "Session indisponible.";
      setLoading(true);
      setError(null);
      setOk(null);

      try {
        const next = {
          ...patch,
          id: userId,
          full_name: buildFullName(
            patch.first_name ?? profile?.first_name ?? null,
            patch.last_name ?? profile?.last_name ?? null
          ),
          updated_at: new Date().toISOString(),
        };

        // Upsert sur PK id (uuid) : ça crée si absent, update sinon
        const { data, error } = await supabase.from("profiles").upsert(next).select("*").single();
        if (error) throw error;

        setProfile((data as any) || null);
        setOk("Profil mis à jour ✅");
        return null;
      } catch (e: any) {
        const message = e?.message || "Impossible d’enregistrer.";
        setError(message);
        return message;
      } finally {
        setLoading(false);
      }
    },
    [userId, profile]
  );

  useEffect(() => {
    if (userId) load();
  }, [userId, load]);

  return { loading, loaded, profile, error, ok, load, save, setProfile };
}
