import { SANDBOX_HOME, SANDBOX_USER } from "@sbx/contract";
import * as Redacted from "effect/Redacted";

import { shellQuote } from "../../../connection/provider/shell.ts";
import type { AgentRunner } from "../AgentRunner.ts";

/** Amp's CLI release in sbx's base image; the controllers container pins the same one. */
const AMP_VERSION = "0.0.1796745649-g55d1ec";

/** Its npm package for each platform holds one binary; npm lists the package's SHA-512. */
const AMP_SHA512 = {
  x64: "db7e7e4d054fd7018770d370c911886abea852de1c46a315079bc87b01ac52711e7b82686b7b0f5c30017e8278796892d43c3667592cf74a87e27212f15e1417",
  arm64:
    "1e1bafc0559d816e29c8a7a51a1af00896826a3fc257b94f3dbe5e67f4f75bbd95d7d01810858cd1aff5cfefdabc8772025ca97e470458d70b14267b0e1bdcdb",
};

/**
 * The layer of Amp's orb image that holds `/opt/amp-wayland` (labwc, waymote), from the image's
 * amd64 and arm64 manifests on 2026-12-15. A layer's digest is the SHA-256 of its blob.
 */
const AMP_WAYLAND_LAYER = {
  x64: "73bd9609aafe1d79152769506fda817a18f2e5169556ad23283e299febbc70b1",
  arm64: "170b40f0f7918e0a91c9b2c4b47ca12677af06ef97c183ccfc0b120694a73320",
};

/** Amp's orb image, which its registry serves to anyone with an anonymous token. */
const AMP_ORB_REPOSITORY = "amp-prod-0/amp-orb/amp-orb";

/**
 * Debian 13's libinput and libwacom, which Amp's labwc was built against: Ubuntu 24.04's are older
 * than it asks for. From Debian's snapshot archive, which keeps every file; SHA-256 per platform.
 */
const DEBIAN_SNAPSHOT = "https://snapshot.debian.org/archive/debian/20261201T000000Z/pool/main";
const LIBINPUT_DEB = "libi/libinput/libinput10_1.28.1-1%2Bdeb13u1";
const LIBINPUT_SHA256 = {
  amd64: "fa967b1a25d8e5c0314459f6abd9e0e7518de7d8e02a8d4e69f51642a88569d4",
  arm64: "a2acd04f3b1e9e91d22a26b63650087a179b6b3dbaddadc92d89edfbb2075ae1",
};
const LIBWACOM_DEB = "libw/libwacom/libwacom9_2.14.0-1";
const LIBWACOM_SHA256 = {
  amd64: "884cb03fe12ffb871f9a199c13d1a455c5abb30b4619c58babb3940755b7b3c8",
  arm64: "8fb8419c43fcc166f996c30cc262fcc86457bdd6f82656dad8619c88dc00b013",
};

/** Where an orb's checkout is when the provider's Repository Setup is off. */
const ORB_CHECKOUT = `${SANDBOX_HOME}/workspace/repo`;

/** Amp's orb providers: a provider's token runs one `amp orb provider`, whose jobs are its orbs. */
export const AmpRunner: AgentRunner = {
  name: "Amp",
  keyLabel: "Orb provider token",
  keyHelp:
    "In Amp, open Settings → Orbs, add a provider, and copy its token. Amp shows it only once.",
  keyUrl: "https://ampcode.com/settings/orbs",
  keyRefusal: (key) => {
    // Amp's provider tokens start `aop_`; its access tokens and API keys don't run a provider.
    if (Redacted.value(key).startsWith("aop_")) return undefined;
    return "That isn't an orb provider token: Amp's start with aop_.";
  },
  sessionTypeLabel: "Orb types",
  sessionTypeHelp:
    "In Amp, edit the provider under Settings → Orbs: turn Repository Setup off, and add these as its orb types. A thread on one gets a sandbox of that repository.",
  keyStep: "Add an orb provider and copy its token",
  sessionTypeStep: "Turn off Repository Setup and add these orb types",
  sessionTypeOf: ({ owner, name }) => `${owner}-${name}`,
  installCommands: [
    // Amp requires its CLI at /usr/local/bin/amp, and replaces it with its newest when an orb starts.
    [
      `case "$(uname -m)" in aarch64) platform=linux-arm64 expected=${AMP_SHA512.arm64} ;; *) platform=linux-x64 expected=${AMP_SHA512.x64} ;; esac`,
      `curl -fsSL -o /tmp/amp.tgz "https://registry.npmjs.org/@ampcode/cli-$platform/-/cli-$platform-${AMP_VERSION}.tgz"`,
      'echo "$expected  /tmp/amp.tgz" | sha512sum -c -',
      "tar -xzf /tmp/amp.tgz -C /tmp package/amp",
      "install -m 755 /tmp/package/amp /usr/local/bin/amp",
      "rm -rf /tmp/amp.tgz /tmp/package",
    ].join(" && "),
    // What Amp's docs say an orb's image needs ("Bring Your Own Image") beyond the base image: tmux
    // for the Terminal tab, ripgrep, which Amp downloads into each orb otherwise, and for the Desktop
    // tab the packages its own image installs and /opt/amp-wayland, copied from its image's layer.
    [
      "apt-get update",
      "DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tmux ripgrep dbus-x11 ffmpeg fonts-dejavu-core foot gsettings-desktop-schemas libegl1 libgles2 libglib2.0-bin libgtk-3-0t64 libinput10 liblcms2-2 libnss3-tools librsvg2-2 libseat1 libxcb-composite0 libxcb-ewmh2 libxcb-icccm4 libxcb-render0 libxcb-res0 libxcb-xfixes0 libxkbcommon0 libxml2 pulseaudio python3 swaybg wlr-randr xsettingsd xwayland",
      "rm -rf /var/lib/apt/lists/*",
    ].join(" && "),
    [
      `case "$(uname -m)" in aarch64) layer=${AMP_WAYLAND_LAYER.arm64} ;; *) layer=${AMP_WAYLAND_LAYER.x64} ;; esac`,
      `token="$(curl -fsSL "https://us-central1-docker.pkg.dev/v2/token?scope=repository:${AMP_ORB_REPOSITORY}:pull" | jq -er .token)"`,
      `curl -fsSL -H "Authorization: Bearer $token" "https://us-central1-docker.pkg.dev/v2/${AMP_ORB_REPOSITORY}/blobs/sha256:$layer" -o /tmp/amp-wayland.tgz`,
      'echo "$layer  /tmp/amp-wayland.tgz" | sha256sum -c -',
      "rm -rf /opt/amp-wayland && tar -xzf /tmp/amp-wayland.tgz -C / opt/amp-wayland",
      "rm /tmp/amp-wayland.tgz",
    ].join(" && "),
    // Amp's desktop puts its own lib/ first on the library path, so labwc finds these there.
    [
      `case "$(uname -m)" in aarch64) architecture=arm64 triplet=aarch64-linux-gnu libinput=${LIBINPUT_SHA256.arm64} libwacom=${LIBWACOM_SHA256.arm64} ;; *) architecture=amd64 triplet=x86_64-linux-gnu libinput=${LIBINPUT_SHA256.amd64} libwacom=${LIBWACOM_SHA256.amd64} ;; esac`,
      `curl -fsSL "${DEBIAN_SNAPSHOT}/${LIBINPUT_DEB}_$architecture.deb" -o /tmp/libinput.deb`,
      `curl -fsSL "${DEBIAN_SNAPSHOT}/${LIBWACOM_DEB}_$architecture.deb" -o /tmp/libwacom.deb`,
      'echo "$libinput  /tmp/libinput.deb" | sha256sum -c -',
      'echo "$libwacom  /tmp/libwacom.deb" | sha256sum -c -',
      "rm -rf /tmp/amp-wayland-libraries && dpkg-deb -x /tmp/libinput.deb /tmp/amp-wayland-libraries && dpkg-deb -x /tmp/libwacom.deb /tmp/amp-wayland-libraries",
      'cp -a /tmp/amp-wayland-libraries/usr/lib/"$triplet"/libinput.so.10* /tmp/amp-wayland-libraries/usr/lib/"$triplet"/libwacom.so.9* /opt/amp-wayland/lib/"$triplet"/',
      "rm -rf /tmp/libinput.deb /tmp/libwacom.deb /tmp/amp-wayland-libraries",
    ].join(" && "),
    // An image whose own desktop points PulseAudio clients at its server (`default-server` in
    // client.conf) would take Amp's desktop sink there, and its session ends; this points them at
    // the session's own.
    [
      "mkdir -p /etc/systemd/system/amp-desktop.service.d",
      `printf '[Service]\\nEnvironment=PULSE_SERVER=unix:${SANDBOX_HOME}/.cache/amp/desktop/runtime/pulse/native\\n' > /etc/systemd/system/amp-desktop.service.d/pulse-server.conf`,
    ].join(" && "),
  ],
  // Amp sets it in each tool command's env; `amp orb bootstrap` and `amp --headless` don't have it.
  agentCommandMarker: "AMP_CURRENT_THREAD_ID",
  launchOf: ({ token, vendorUrl, checkout }) => {
    const env: Record<string, string | Redacted.Redacted> = {
      ORB_TOKEN: token,
      // As root, Amp still works in the sandbox user's home, as Amp's own examples set it.
      USER: SANDBOX_USER,
    };
    if (vendorUrl !== null) env.AMP_URL = vendorUrl;
    // A plain sandbox has no checkout to link: Amp clones the repository itself where its orb
    // provider has Repository Setup on.
    if (checkout === null) {
      return {
        prepare: `mkdir -p ${shellQuote(`${SANDBOX_HOME}/workspace`)}`,
        command: "exec amp orb bootstrap",
        env,
      };
    }
    const checkoutPath = checkout.path;
    return {
      prepare: [
        `mkdir -p ${shellQuote(`${SANDBOX_HOME}/workspace`)}`,
        `if [ -e ${shellQuote(ORB_CHECKOUT)} ] && [ ! -L ${shellQuote(ORB_CHECKOUT)} ]; then echo "Amp cloned the repository into ${ORB_CHECKOUT} itself: turn Repository Setup off for this orb provider in Amp, so the agent works in the sandbox's checkout." >&2; exit 1; fi`,
        `ln -sfn ${shellQuote(checkoutPath)} ${shellQuote(ORB_CHECKOUT)}`,
        // Amp asks for `origin/HEAD`, which a clone of one branch may not set.
        `git -C ${shellQuote(checkoutPath)} symbolic-ref -q refs/remotes/origin/HEAD > /dev/null || git -C ${shellQuote(checkoutPath)} remote set-head origin ${shellQuote(checkout.defaultBranch)}`,
      ].join("\n"),
      command: "exec amp orb bootstrap",
      env,
    };
  },
};
