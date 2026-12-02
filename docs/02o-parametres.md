# Cockpit bailleur — onglet Paramètres

`components/landlord/sections/SectionParametres.tsx` (361 lignes). Le plus simple des onglets du cockpit bailleur — deux responsabilités sans lien entre elles.

## 1. Réorganisation de la navigation

Drag-and-drop pour réordonner les 15 onglets (`navOrder`, cf. [docs/02-espace-bailleur-shell.md](02-espace-bailleur-shell.md) → `navigation.ts`). `moveNear()` déplace une clé avant/après une autre dans le tableau d'ordre. Persisté via `onNavOrderChange` (remonté au `DashboardShell` parent) — stockage exact (localStorage vs table settings) pas vérifié ici en détail, deux clés identiques (`navStorageKey`/`navSettingsKey`) suggèrent une transition en cours ou une redondance mineure à clarifier si on y touche.

## 2. Réglages bailleur globaux (`LandlordSettings`, une ligne par utilisateur)

Nom/adresse d'émission par défaut (`default_city`, `default_issue_place` — utilisés pour générer quittances/documents), moyen de paiement par défaut, **IBAN/BIC** (validés via `isValidIban()`, affichage formaté par groupes de 4 — `lib/validateIban.ts`), et les réglages par défaut d'envoi automatique des quittances (`auto_send_enabled/frequency/day/hour`).

**Distinction à garder en tête** : ces `auto_send_*` sont des **valeurs par défaut globales**, différentes de `leases.auto_quittance_enabled`/`auto_reminder_enabled` (réglage par bail, documenté dans [docs/02d-baux.md](02d-baux.md)). Pas vérifié ici lequel prévaut si les deux divergent (probablement le réglage par bail, plus spécifique) — à clarifier si on touche à l'un des deux systèmes.

**IBAN/BIC semblent informatifs** (affichés sur les quittances), pas utilisés pour un prélèvement SEPA réel — lokt.fr ne semble pas traiter de paiements lui-même d'après tout ce qui a été documenté jusqu'ici (le bailleur confirme manuellement les paiements reçus ailleurs). À confirmer si on retouche ce domaine.
