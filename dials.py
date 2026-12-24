"""A film's fear profile: seven dials from 0 to 9, worked out from what's known about it.

    dread   slow, mounting unease          bleak   how grim it leaves you
    jumps   sudden scares                  fun     how good a time it is with friends
    gore    blood and injury               pace    0 is glacial, 9 doesn't let up
    weird   how far it strays from normal

Everything here is an estimate: from tags (hand-picked ones count for more), TMDB's keywords, the certificate, the year
and the length. The page says so. Also here: the content notes that TMDB's keywords can tell us about, and a better guess
at the gore level for films nobody here has checked. Used by world.py."""
import re

DIALS = ["dread", "jumps", "gore", "weird", "bleak", "fun", "pace"]

BASE = {"dread": 4.4, "jumps": 4.0, "weird": 2.4, "bleak": 3.4, "fun": 3.8, "pace": 5.0}
TAGS = {
    "slow-burn": dict(dread=2.6, jumps=-1.4, bleak=.5, fun=-1.4, pace=-3.0),
    "psychological": dict(dread=1.1, jumps=-.6, weird=.6, bleak=.9, fun=-.9, pace=-.8),
    "isolation": dict(dread=1.0, bleak=.4),
    "ghost": dict(dread=.9, jumps=1.3, weird=.2, pace=-.4),
    "folk": dict(dread=1.3, jumps=-.6, weird=1.1, bleak=.5, fun=-.5, pace=-.9),
    "cosmic": dict(dread=1.5, weird=2.6, bleak=.6, pace=-.2),
    "occult": dict(dread=.8, weird=.6, bleak=.2),
    "possession": dict(dread=.8, jumps=1.6, weird=.3, bleak=.3),
    "paranoia": dict(dread=1.6, weird=.4, bleak=.5),
    "liminal": dict(dread=1.6, weird=3.0, fun=-.5, pace=-.5),
    "grief": dict(dread=.9, jumps=-.3, bleak=2.0, fun=-2.0, pace=-.9),
    "claustrophobic": dict(dread=1.1, jumps=.5, bleak=.3, pace=.3),
    "bleak": dict(dread=.9, bleak=3.6, fun=-2.2, pace=-.2),
    "religious": dict(dread=.4, bleak=.2, fun=-.3),
    "witch": dict(dread=.4, jumps=.3, weird=.3),
    "found-footage": dict(dread=.7, jumps=1.1, weird=.2, pace=.2),
    "home-invasion": dict(dread=1.2, jumps=.8, weird=-.8, bleak=1.0, fun=-.4, pace=.9),
    "cult": dict(dread=.8, weird=.6, bleak=.6),
    "mystery": dict(dread=.4, jumps=-.4, pace=-.4),
    "survival": dict(dread=.4, weird=-.4, bleak=.4, pace=.9),
    "creature": dict(dread=-.2, jumps=1.0, bleak=-.3, fun=1.1, pace=.7),
    "slasher": dict(dread=-.1, jumps=1.8, weird=-1.0, fun=.8, pace=1.0),
    "outbreak": dict(jumps=1.0, bleak=.7, fun=.5, pace=1.5),
    "jumpy": dict(dread=.4, jumps=3.4, fun=.5, pace=.4),
    "body-horror": dict(dread=.3, weird=1.9, bleak=.6),
    "comedy": dict(dread=-1.7, jumps=-.4, bleak=-2.0, fun=3.2, pace=.5),
    "action": dict(dread=-1.4, weird=-.4, bleak=-.8, fun=1.4, pace=2.5),
    "animated": dict(dread=-.8, jumps=-.8, weird=.8, fun=.3),
    "anthology": dict(dread=-.5, weird=.4, bleak=-.2, fun=.8),
    "sci-fi": dict(dread=-.1, weird=.7, fun=.2),
    "space": dict(dread=.4, weird=.4),
    "practical-fx": dict(weird=.4, fun=1.0),
    "vampire": dict(fun=.3),
    "period": dict(jumps=-.4, pace=-.5),
    "sea": dict(dread=.3),
}
# Keyword patterns: (pattern, {dial: nudge for each keyword that fits}).
KEYS = [
    (r"suspens|ominous|forebod|^tense|sinister|eerie|atmospheric|^haunting|dread|unsettling|creepy|anxious|slow.?burn", dict(dread=1.0, fun=-.2)),
    (r"jump ?scare", dict(jumps=3.0)),
    (r"frightened|shocking|haunted house|evil spirit|vengeful ghost|supernatural horror|poltergeist|startling|evil doll|creepy doll|scary", dict(jumps=.8)),
    (r"surreal|absurd|avant.?garde|experimental|bizarre|dream|psychedelic|psychotronic|lovecraft|art ?house|bewildered|baffled|ambiguous|time loop|parallel (world|universe)|weird|cosmic|hallucinat|doppelg", dict(weird=1.3)),
    (r"^grim|nihil|depress|tragic|hopeless|loss of (a )?(loved|child|son|daughter|wife|husband|mother|father)|death of (a )?(child|son|daughter)|child murder|child abuse|dreary|somber|gloomy|melancholy|distress|despair|suicide|^rape|cruelty|brutality|harsh", dict(bleak=1.0, fun=-.9)),
    (r"torture|sadis|^snuff|disturbed", dict(bleak=.7, fun=-.6)),
    (r"campy|spoof|parody|dark comedy|hilarious|amused|playful|witty|b.?movie|ridiculous|so bad|whimsical|horror comedy|cheerful|joyous", dict(fun=1.2, dread=-.9, bleak=-1.1)),
    (r"creature feature|giant monster|kaiju|halloween|vibrant|christmas|holiday horror|teen (horror|movie)|summer camp|monster movie|exuberant|creature comedy", dict(fun=.7)),
    (r"chase|killing spree|frantic|^intense|explosion|martial arts|zombie apocalypse|escape|death game|race against", dict(pace=.8)),
    (r"meditative|melancholy|slow cinema|slow.?burn|silent film|contemplative", dict(pace=-1.2)),
    (r"silent film", dict(jumps=-2.0, weird=.8)),
]
KEYS = [(re.compile(p), n) for p, n in KEYS]
LIMIT = {"dread": 2.0, "jumps": 3.0, "weird": 3.6, "bleak": 3.4, "fun": 3.0, "pace": 2.0}   # the most keywords can move a dial
GORY = re.compile(r"^(gore|gory|splatter.*|blood and gore|torture porn|gore ?fest|bloody|bloody death|extreme (violence|horror|gore)|dismember.*|decapitation|disembowel.*|entrails|mutilation|body mutilation|sadistic torture|flesh.?eating|slapstick gore)$")
GORE = {"L": 1.6, "M": 4.2, "H": 7.0, "X": 8.8, "U": 4.2}

# Content notes TMDB's keywords can vouch for. A miss means nobody tagged it, not that it isn't there.
NOTES = [
    ("spiders", r"spider(?!.?man)|arachn|tarantula"),
    ("snakes", r"\bsnakes?\b|serpent|anaconda|\bpython\b|rattlesnake"),
    ("clowns", r"\bclowns?\b"),
    ("animal-harm", r"(animal|dog|cat|horse) (cruelty|abuse|death|killing|mutilation|torture)|killing (of )?(a|an|the)? ?(dog|cat|animal|horse)|dead (dog|cat|animals?|horse)|death of (a )?(dog|cat|pet)|animal sacrifice|dog killed|pet death"),
    ("child-harm", r"child (abuse|murder|death|sacrifice|sexual abuse|killer victim)|murder of a child|infanticide|dead (child|children|baby)|death of (a )?(child|baby)|violence against a child|mass child killing|child molest"),
    ("sexual-violence", r"^(attempted |gang |date |male |statutory )?rape\b|rape (and|victim|attempt|revenge|scene|of)|sexual (abuse|assault|violence|torture|sadism)|molestation|child molest"),
    ("self-injury", r"suicid|self.?(harm|mutilation|injury|immolation)"),
    ("torture", r"tortur"),
    ("cannibalism", r"cannibal|human flesh"),
]
NOTES = [(flag, re.compile(p)) for flag, p in NOTES]


def notes(keys):
    return {flag for flag, p in NOTES for k in keys if p.search(k)}


def gory(keys):
    """How strongly the keywords say gore: 0, 1 or 2."""
    n = sum(1 for k in keys if GORY.match(k))
    strong = any(re.match(r"splatter|blood and gore|torture porn|gore ?fest|extreme", k) for k in keys)
    return 2 if strong or n >= 3 else 1 if n else 0


def better_gore(level, keys, comedy=False):
    """A film's estimated gore level, once TMDB's keywords have had their say. Never lowers it."""
    k = gory(keys)
    if k == 2:
        return "H" if level in ("L", "M", "U") else level
    if k == 1:
        return {"L": "M", "U": "M", "M": "H"}.get(level, level)
    return level


def profile(strong, auto, keys, gore, year=None, runtime=None):
    """Seven digits, in DIALS order. strong: hand-picked tags, most important first. auto: tags worked out by rule."""
    v = dict(BASE)
    for i, t in enumerate(strong):
        for d, n in TAGS.get(t, {}).items():
            v[d] += n * (1 if i < 4 else .7)
    for t in auto:
        if t not in strong:
            for d, n in TAGS.get(t, {}).items():
                v[d] += n * (.35 if strong else .7)
    nudge = dict.fromkeys(BASE, 0.0)
    for p, effect in KEYS:
        hits = min(3, sum(1 for k in keys if p.search(k)))
        for d, n in effect.items():
            nudge[d] += n * hits
    for d, n in nudge.items():
        v[d] += max(-LIMIT[d], min(LIMIT[d], n))
    if year:
        v["jumps"] += -2.4 if year < 1960 else -1.2 if year < 1980 else .3 if year >= 2005 else 0
        v["pace"] += -.7 if year < 1970 else 0
    if runtime:
        v["pace"] += .5 if runtime < 85 else -.7 if runtime > 128 else 0
    v["gore"] = GORE.get(gore, 4.2) + .5 * gory(keys)
    if v["gore"] >= 8 and v["fun"] < 5:
        v["bleak"] += 1.4
    return "".join(str(int(max(0, min(9, round(v[d]))))) for d in DIALS)
