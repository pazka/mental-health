/** Login page: posts the password, then goes to the app. Nothing else is public. */
const form = document.getElementById("login");
const error = document.getElementById("error");

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true;
  error.textContent = "";
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" },
      body: JSON.stringify({ password: form.password.value }),
    });
    if (res.ok) return location.replace("/");
    const body = await res.json().catch(() => ({}));
    error.textContent =
      res.status === 429
        ? `Trop d’essais : réessayez dans ${body.retry_s} s.`
        : res.status === 503
          ? "Aucun mot de passe n’est configuré sur le serveur."
          : "Mot de passe incorrect.";
  } catch {
    error.textContent = "Le serveur ne répond pas.";
  } finally {
    button.disabled = false;
    form.password.select();
  }
});
