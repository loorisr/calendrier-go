# Calendrier

Interface web légère pour [Radicale](https://radicale.org) : voir, créer, modifier et supprimer des événements. Un seul conteneur, sans base de données ; tout reste dans Radicale.

## Déployer

Indiquer l'adresse de Radicale dans un fichier `.env`, puis démarrer :

```sh
cp .env.example .env   # puis modifier RADICALE_URL
docker compose up -d --build
```

Dans Caddy (HTTPS obligatoire hors de chez soi : le mot de passe passe à chaque requête) :

```
calendrier.example.org {
	reverse_proxy 127.0.0.1:8080
}
```

Si Caddy tourne lui-même dans Docker, mettre les deux conteneurs sur le même réseau et utiliser `calendrier:8080`.

| Variable | Rôle |
|---|---|
| `RADICALE_URL` | Adresse de Radicale, sans chemin. Une adresse interne fonctionne aussi. |
| `EXTRA_CALENDARS` | Calendriers partagés par un autre compte : `/alice/famille/,/bob/maison/`. Les comptes sans accès ne les voient pas. Ces chemins sont lisibles sans connexion dans `/config.json`. |

La connexion utilise le compte Radicale. Pour se déconnecter, fermer le navigateur.

## Raccourcis

`n` nouveau · `t` aujourd'hui · `m` mois · `s` semaine · `l` liste · `←` `→` naviguer

## Limites

- Événements récurrents : modification de toute la série seulement (titre, lieu, description, et l'heure si aucune date n'a été déplacée ou supprimée). Ils se créent depuis le téléphone.
- Un événement au calcul démesuré (répété chaque minute ou chaque seconde sans fin, par exemple) n'est pas affiché.
- Pas de tâches, d'invitations ni de mode hors ligne.

## Développer

```sh
npm ci && npm test && npm run build && go test ./...
RADICALE_URL=http://localhost:5232 go run .
```
