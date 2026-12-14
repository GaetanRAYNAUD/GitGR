import { describe, expect, it } from "vitest";
import i18n from "../i18n";
import { errorMessage } from "./errors";

const t = i18n.t.bind(i18n);

describe("errorMessage", () => {
  it("traduit un code connu", () => {
    expect(errorMessage(t, "not_a_repo")).toBe("Ce dossier n’est pas un dépôt Git.");
    expect(errorMessage(t, "dubious_ownership")).toMatch(/safe\.directory/);
  });

  it("affiche tel quel un message brut de git, même avec . et :", () => {
    const raw = "fatal: unable to access 'https://x.y/z.git': Could not resolve host";
    expect(errorMessage(t, raw)).toBe(raw);
  });

  it("code suivi d'une autre erreur : les deux traduits", () => {
    expect(errorMessage(t, "review_comments_published:not_a_repo")).toBe("Les commentaires de la relecture sont publiés, mais la suite a échoué : Ce dossier n’est pas un dépôt Git.");
    // Un autre code avec « : » reste tel quel.
    expect(errorMessage(t, "ci_dispatch_refused:Reference not found")).toBe("ci_dispatch_refused:Reference not found");
  });

  it("vérification d'un compte : la cause du refus est dite", () => {
    expect(errorMessage(t, "token_rejected:Bad credentials")).toBe("Token refusé par la forge (« Bad credentials ») : reconnectez le compte.");
    expect(errorMessage(t, "token_other_account:camille")).toBe("Le token enregistré ouvre un autre compte (camille) : reconnectez le compte.");
    expect(errorMessage(t, "token_unreadable")).toMatch(/vide ou abîmé/);
  });

  it("opération en échec : l'auto-stash resté dans la pile est dit après l'erreur", () => {
    const msg = errorMessage(t, "autostash_kept:unresolved_conflicts");
    expect(msg.startsWith(errorMessage(t, "unresolved_conflicts"))).toBe(true);
    expect(msg).toMatch(/restent dans la pile des stashes/);
  });

  it("affiche tel quel un code inconnu", () => {
    expect(errorMessage(t, "code_inconnu")).toBe("code_inconnu");
  });
});
