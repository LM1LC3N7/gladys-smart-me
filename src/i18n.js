// -----------------------------------------------------------------------------
// Runtime texts shown in Gladys. Every text is a { en, fr } object. They never
// quote a text of the cloud, the user name nor the password: only our own words,
// error codes, counts and the values we checked.
// -----------------------------------------------------------------------------

const seconds = (ms) => Math.max(1, Math.round(ms / 1000));
const minutes = (ms) => Math.max(1, Math.round(ms / 60_000));
const hours = (ms) => Math.max(1, Math.round(ms / 3_600_000));
export const delay = (ms) => {
  if (ms >= 2 * 3_600_000) return { en: `${hours(ms)} h`, fr: `${hours(ms)} h` };
  // Rounded first: 59.99 s is told "1 min", never "60 s".
  if (Math.round(ms / 1000) >= 60) return { en: `${minutes(ms)} min`, fr: `${minutes(ms)} min` };
  return { en: `${seconds(ms)} s`, fr: `${seconds(ms)} s` };
};

/** Our words for an error code of src/smartme/client.js. */
const REASON = {
  timeout: { en: 'no answer', fr: 'pas de réponse' },
  unreachable: { en: 'unreachable', fr: 'injoignable' },
  http: { en: 'HTTP error', fr: 'erreur HTTP' },
  not_found: { en: 'address not found (404)', fr: 'adresse introuvable (404)' },
  server: { en: 'error of the cloud', fr: 'erreur du cloud' },
  rate_limited: { en: 'too many requests', fr: 'trop de requêtes' },
  too_large: { en: 'answer too large', fr: 'réponse trop grande' },
  redirect: { en: 'unexpected redirection', fr: 'redirection inattendue' },
  bad_answer: { en: 'unexpected answer', fr: 'réponse inattendue' },
  refused: { en: 'login refused', fr: 'connexion refusée' },
};

export function reason(err) {
  const text = REASON[err?.code] ?? { en: 'unexpected error', fr: 'erreur inattendue' };
  const status =
    (err?.code === 'http' || err?.code === 'server') && Number.isInteger(err.status)
      ? ` ${err.status}`
      : '';
  return { en: `${text.en}${status}`, fr: `${text.fr}${status}` };
}

const kwh = (value) => Math.round(value * 1000) / 1000;

const join = (lang, first, notes) => [first[lang], ...notes.map((n) => n[lang])].join(' ');
const withNotes = (first, notes) => ({
  en: join('en', first, notes),
  fr: join('fr', first, notes),
});

/** One index held back, in a list: its meter and its values. */
const heldLine = ({ label, direction, from, to }) =>
  direction === 'down'
    ? {
        en: `${label}: ${kwh(from)} -> ${kwh(to)} kWh (a drop: never accepted, the index goes on by itself when the register comes back; above the reference, after an accepted jump, it is held as a jump: two clicks)`,
        fr: `${label} : ${kwh(from)} -> ${kwh(to)} kWh (une baisse : jamais acceptée, l’index reprend seul quand le registre revient ; au-dessus de la référence, après un saut accepté, elle est retenue comme un saut : deux clics)`,
      }
    : {
        en: `${label}: ${kwh(from)} -> ${kwh(to)} kWh (+${kwh(to - from)} kWh counted at once)`,
        fr: `${label} : ${kwh(from)} -> ${kwh(to)} kWh (+${kwh(to - from)} kWh comptés d’un coup)`,
      };

const lines = (items) => ({
  en: items.map((i) => heldLine(i).en).join('; '),
  fr: items.map((i) => heldLine(i).fr).join(' ; '),
});

export const T = {
  incomplete: {
    en: 'Enter the user name and the password of your smart-me account (the ones of the smart-me web portal or app).',
    fr: 'Saisissez le nom d’utilisateur et le mot de passe de votre compte smart-me (ceux du portail web ou de l’app smart-me).',
  },
  /** `status`: the HTTP status of the refusal, when there was one. */
  refused: (status) => {
    const http = Number.isInteger(status) ? ` (HTTP ${status})` : '';
    return {
      en: `smart-me refused the login${http} (user name or password wrong, or API access closed): nothing more is sent with these credentials by itself. Check them on the smart-me web portal, then save the right ones; or click "Test the connection" for one more try (not sooner than the interval).`,
      fr: `smart-me a refusé la connexion${http} (nom d’utilisateur ou mot de passe erroné, ou accès à l’API fermé) : plus rien n’est envoyé de lui-même avec ces identifiants. Vérifiez-les sur le portail web smart-me, puis enregistrez les bons ; ou cliquez sur « Tester la connexion » pour un nouvel essai (pas avant l’intervalle).`,
    };
  },
  /** `notes`: { en, fr } texts added after the failure (an index held back). */
  unreachable: (err, wait, notes = []) =>
    withNotes(
      {
        en: `smart-me could not be read (${reason(err).en}): new try in ${delay(wait).en}.`,
        fr: `smart-me n’a pas pu être lu (${reason(err).fr}) : nouvel essai dans ${delay(wait).fr}.`,
      },
      notes,
    ),
  /** HTTP 429 or 5xx: a pause, kept across restarts. */
  paused: (err, wait, notes = []) =>
    withNotes(
      {
        en: `smart-me asks to wait (${reason(err).en}): reads paused, new try in ${delay(wait).en}.`,
        fr: `smart-me demande d’attendre (${reason(err).fr}) : lectures en pause, nouvel essai dans ${delay(wait).fr}.`,
      },
      notes,
    ),
  configUnread: (wait) => ({
    en: `Gladys could not give the configuration of the integration: new try in ${delay(wait).en}.`,
    fr: `Gladys n’a pas pu donner la configuration de l’intégration : nouvel essai dans ${delay(wait).fr}.`,
  }),
  waiting: (next) => ({
    en: `Waiting for the first read of smart-me (in ${delay(next).en}).`,
    fr: `En attente de la première lecture d’smart-me (dans ${delay(next).fr}).`,
  }),
  noMeter: {
    en: 'Connected to smart-me, but this account has no electricity meter.',
    fr: 'Connecté à smart-me, mais ce compte n’a aucun compteur d’électricité.',
  },
  /** `count`: meters read; `notes`: { en, fr } texts added after. */
  ok: (count, notes = []) =>
    withNotes(
      {
        en: `Connected to smart-me: ${count} meter(s).`,
        fr: `Connecté à smart-me : ${count} compteur(s).`,
      },
      notes,
    ),
  notes: {
    noDevice: {
      en: 'Create the devices from the "Discover" tab to receive their values.',
      fr: 'Créez les appareils depuis l’onglet « Découverte » pour recevoir leurs valeurs.',
    },
    failing: (count) => ({
      en: `${count} meter(s) not read this time (new try at the next read).`,
      fr: `${count} compteur(s) non lu(s) cette fois (nouvel essai à la prochaine lecture).`,
    }),
    truncated: {
      en: 'Only the first 20 electricity meters of the account are read.',
      fr: 'Seuls les 20 premiers compteurs d’électricité du compte sont lus.',
    },
    skipped: (count) => ({
      en: `${count} device(s) without a usable identifier: no Gladys device for them.`,
      fr: `${count} appareil(s) sans identifiant utilisable : pas d’appareil Gladys pour eux.`,
    }),
    unsupported: (count) => ({
      en: `${count} device(s) of a kind this integration does not read (only electricity meters), or without any value in a known unit yet.`,
      fr: `${count} appareil(s) d’un type que l’intégration ne lit pas (seulement les compteurs d’électricité), ou encore sans valeur dans une unité connue.`,
    }),
    stale: (count) => ({
      en: `${count} meter(s) whose last values are more than 15 minutes old at smart-me: their power and voltages are not sent.`,
      fr: `${count} compteur(s) dont les dernières valeurs datent de plus de 15 minutes chez smart-me : leur puissance et leurs tensions ne sont pas envoyées.`,
    }),
    undated: (count) => ({
      en: `${count} meter(s) whose values smart-me gives without a readable date (or without the time of smart-me): their age is unknown, so their power and voltages are not sent; the counters go on.`,
      fr: `${count} compteur(s) dont smart-me donne les valeurs sans date lisible (ou sans l’heure de smart-me) : leur âge est inconnu, leur puissance et leurs tensions ne sont donc pas envoyées ; les compteurs continuent.`,
    }),
    offline: (count) => ({
      en: `${count} meter(s) silent for more than 2 hours at smart-me, or disabled there: nothing of them is sent.`,
      fr: `${count} compteur(s) muet(s) depuis plus de 2 heures chez smart-me, ou désactivé(s) là-bas : rien d’eux n’est envoyé.`,
    }),
    memory: {
      en: 'The state file in /data cannot be read: the consumption index is not sent and nothing is written there until it reads again (new try every 10 s).',
      fr: 'Le fichier d’état de /data est illisible : l’index de consommation n’est pas envoyé et rien n’y est écrit tant qu’il ne se relit pas (nouvel essai toutes les 10 s).',
    },
    budget: {
      en: 'Many values: some are sent at the next read (at most 280 values a minute).',
      fr: 'Beaucoup de valeurs : certaines sont envoyées à la prochaine lecture (280 valeurs par minute au plus).',
    },
    held: (items) => ({
      en: `Consumption index held back, not sent to the energy monitoring: ${lines(items).en}.${items.some((i) => i.direction === 'up') ? ' For a jump: if this energy was really consumed, click "Accept the held index" twice in the configuration of the integration.' : ''} Saving the configuration accepts nothing.`,
      fr: `Index de consommation retenu, non envoyé au suivi énergétique : ${lines(items).fr}.${items.some((i) => i.direction === 'up') ? ' Pour un saut : si cette énergie a vraiment été consommée, cliquez deux fois sur « Accepter l’index retenu » dans la configuration de l’intégration.' : ''} Enregistrer la configuration n’accepte rien.`,
    }),
  },
  accept: {
    nothing: {
      en: 'No index is held back: nothing to accept.',
      fr: 'Aucun index n’est retenu : rien à accepter.',
    },
    drop: {
      en: 'The index held back is a drop: it is never accepted, the index goes on by itself when the register comes back (if it comes back above the reference after an accepted jump, it is held as a jump, accepted in two clicks). A meter really replaced or reset: delete its device and create it again from the Discover tab. Nothing to accept.',
      fr: 'L’index retenu est une baisse : elle n’est jamais acceptée, l’index reprend seul quand le registre revient (s’il revient au-dessus de la référence après un saut accepté, il est retenu comme un saut, accepté en deux clics). Un compteur vraiment remplacé ou remis à zéro : supprimez son appareil et recréez-le depuis l’onglet Découverte. Rien à accepter.',
    },
    /** First click: what a second click would take, nothing taken yet. `drops`: drops held, never taken. */
    list: (items, within, drops = 0) => ({
      en: `Held back: ${lines(items).en}. Nothing accepted yet: click "Accept the held index" again within ${delay(within).en} to accept exactly these values (counted at the next read). A value that changes meanwhile stays held: click twice between two reads.${drops > 0 ? ` ${drops} drop(s) also held: never accepted, they correct themselves.` : ''}`,
      fr: `Retenu : ${lines(items).fr}. Rien n’est encore accepté : cliquez à nouveau sur « Accepter l’index retenu » dans les ${delay(within).fr} pour accepter exactement ces valeurs (comptées à la prochaine lecture). Une valeur qui change d’ici là reste retenue : cliquez donc deux fois entre deux lectures.${drops > 0 ? ` ${drops} baisse(s) aussi retenue(s) : jamais acceptée(s), elle(s) se corrige(nt) seule(s).` : ''}`,
    }),
    /** Second click. */
    done: (taken, changed) => ({
      en: `${taken.length > 0 ? `Accepted: ${lines(taken).en}; sent at the next read (plus what the home uses meanwhile), a different value stays held.` : 'Nothing accepted.'}${changed > 0 ? ` ${changed} value(s) changed since the list: still held, click again to see them.` : ''}`,
      fr: `${taken.length > 0 ? `Accepté : ${lines(taken).fr} ; envoyé à la prochaine lecture (plus ce que le foyer consomme d’ici là), une autre valeur reste retenue.` : 'Rien n’est accepté.'}${changed > 0 ? ` ${changed} valeur(s) ont changé depuis la liste : toujours retenue(s), cliquez à nouveau pour les voir.` : ''}`,
    }),
  },
  test: {
    /** The outcome of a read, `ago` ms ago (0: just now), the next one in `next` ms. */
    reading: (count, ago, next) => ({
      en: `${Math.round(ago / 1000) > 0 ? `Last read ${delay(ago).en} ago` : 'Read now'}: ${count} meter(s).${next > 0 ? ` Next read in ${delay(next).en}.` : ''}`,
      fr: `${Math.round(ago / 1000) > 0 ? `Dernière lecture il y a ${delay(ago).fr}` : 'Lu à l’instant'} : ${count} compteur(s).${next > 0 ? ` Prochaine lecture dans ${delay(next).fr}.` : ''}`,
    }),
    failed: (err, ago, next) => ({
      en: `${Math.round(ago / 1000) > 0 ? `Last read ${delay(ago).en} ago` : 'Read now'}: smart-me could not be read (${reason(err).en}).${next > 0 ? ` Next read in ${delay(next).en}.` : ''}`,
      fr: `${Math.round(ago / 1000) > 0 ? `Dernière lecture il y a ${delay(ago).fr}` : 'Lu à l’instant'} : smart-me n’a pas pu être lu (${reason(err).fr}).${next > 0 ? ` Prochaine lecture dans ${delay(next).fr}.` : ''}`,
    }),
    notYet: (next) => ({
      en: `No read yet with this configuration: the first one comes in ${delay(next).en} (never sooner than the interval).`,
      fr: `Pas encore de lecture avec cette configuration : la première vient dans ${delay(next).fr} (jamais avant l’intervalle).`,
    }),
    refusedWait: (next) => ({
      en: `smart-me refused these credentials. One more try is possible in ${delay(next).en} (never sooner than the interval); or save other credentials.`,
      fr: `smart-me a refusé ces identifiants. Un nouvel essai est possible dans ${delay(next).fr} (jamais avant l’intervalle) ; ou enregistrez d’autres identifiants.`,
    }),
    slow: {
      en: 'smart-me is slow to answer: look at the integration status in a minute.',
      fr: 'smart-me tarde à répondre : regardez l’état de l’intégration dans une minute.',
    },
  },
};
