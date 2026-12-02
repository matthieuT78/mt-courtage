import { describe, expect, it } from "vitest";
import { getLeaseRentPeriod } from "../../lib/rentPeriod";

// Régression 2026-12-01 : getLeaseRentPeriod() clippait periodEnd sur
// lease.end_date brut, qui reste figé sur le terme d'origine pour un bail en
// reconduction tacite (cf. lib/landlord/leaseRenewal.ts) — dès que le mois
// demandé dépassait ce terme, periodStart > periodEnd et la fonction
// renvoyait null pour un bail pourtant toujours actif. Impact réel avant
// correctif : plus de loyer/quittance/relance calculés dès le 1er
// renouvellement silencieux (quittances, finance, dashboard, 4 crons).
describe("getLeaseRentPeriod — reconduction tacite", () => {
  const renewingLease = {
    start_date: "2025-01-15",
    end_date: "2026-01-14", // figé, 12 mois après le début
    rent_amount: 1000,
    charges_amount: 50,
    status: "active",
    lease_kind: "furnished_primary",
    auto_renewal_enabled: true,
  };

  it("calcule normalement le mois dans le 1er terme contractuel", () => {
    const period = getLeaseRentPeriod(renewingLease, "2025-06");
    expect(period).not.toBeNull();
    expect(period?.total).toBe(1050);
    expect(period?.prorated).toBe(false);
  });

  it("ne renvoie plus null pour un mois après le terme d'origine tant que le bail est actif et se reconduit", () => {
    const period = getLeaseRentPeriod(renewingLease, "2026-11");
    expect(period).not.toBeNull();
    expect(period?.total).toBe(1050);
    expect(period?.prorated).toBe(false);
  });

  it("prorate correctement le mois de sortie une fois le bail réellement terminé", () => {
    const endedLease = { ...renewingLease, status: "ended", end_date: "2026-06-20" };
    const period = getLeaseRentPeriod(endedLease, "2026-06");
    expect(period).not.toBeNull();
    expect(period?.billedDays).toBe(20);
    expect(period?.prorated).toBe(true);
  });

  it("renvoie null pour le mois suivant un bail réellement terminé", () => {
    const endedLease = { ...renewingLease, status: "ended", end_date: "2026-06-20" };
    expect(getLeaseRentPeriod(endedLease, "2026-07")).toBeNull();
  });

  it("renvoie null après le terme pour un type de bail sans reconduction tacite (étudiant)", () => {
    const studentLease = { ...renewingLease, lease_kind: "furnished_student" };
    expect(getLeaseRentPeriod(studentLease, "2026-11")).toBeNull();
  });

  it("renvoie null après le terme si le bailleur a explicitement désactivé la reconduction", () => {
    const noRenewalLease = { ...renewingLease, auto_renewal_enabled: false };
    expect(getLeaseRentPeriod(noRenewalLease, "2026-11")).toBeNull();
  });
});
