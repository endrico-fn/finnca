#!/usr/bin/env bash
set -euo pipefail

REPO="endrico-fn/finnca"
VERSION=""
METHOD="appimage"
UNINSTALL=0

usage() {
  cat <<'EOF'
Finnca Installer (Linux & macOS)

Usage:
  install.sh [options]

Options:
  --version vX.Y.Z           Install a specific release tag (default: latest)
  --method appimage|deb|rpm  Linux install format (default: appimage)
  --uninstall                Remove an existing Finnca user installation
  --help                     Show this help message

Note:
  On Linux, AppImage installs under ~/.local without sudo so in-app signed
  auto-updates can replace the binary cleanly.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      VERSION="${2:-}"
      shift 2
      ;;
    --method)
      METHOD="${2:-}"
      shift 2
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

detect_os() {
  case "$(uname -s)" in
    Linux) echo "linux" ;;
    Darwin) echo "macos" ;;
    *)
      echo "Unsupported OS: $(uname -s)" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo "x86_64" ;;
    aarch64|arm64) echo "aarch64" ;;
    *)
      echo "Unsupported architecture: $(uname -m)" >&2
      exit 1
      ;;
  esac
}

sha256_file() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print $1}'
  else
    echo "Neither sha256sum nor shasum found." >&2
    exit 1
  fi
}

uninstall_finnca() {
  local os
  os="$(detect_os)"
  if [[ "$os" == "linux" ]]; then
    rm -f "$HOME/.local/share/finnca/Finnca.AppImage"
    rm -f "$HOME/.local/bin/finnca"
    rm -f "$HOME/.local/share/applications/finnca.desktop"
    rm -f "$HOME/.local/share/icons/hicolor/scalable/apps/finnca.svg"
    echo "Removed Finnca AppImage user installation."
  else
    if [[ -d "/Applications/Finnca.app" ]]; then
      rm -rf "/Applications/Finnca.app"
      echo "Removed /Applications/Finnca.app"
    elif [[ -d "$HOME/Applications/Finnca.app" ]]; then
      rm -rf "$HOME/Applications/Finnca.app"
      echo "Removed $HOME/Applications/Finnca.app"
    else
      echo "Finnca.app was not found in Applications."
    fi
  fi
}

if [[ "$UNINSTALL" -eq 1 ]]; then
  uninstall_finnca
  exit 0
fi

OS="$(detect_os)"
ARCH="$(detect_arch)"

if [[ "$OS" == "linux" && "$ARCH" != "x86_64" ]]; then
  echo "Prebuilt Linux packages currently target x86_64 only (detected: $ARCH)." >&2
  exit 1
fi

if [[ -z "$VERSION" ]]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  VERSION="$(curl -fsSL "$API_URL" | sed -n 's/.*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [[ -z "$VERSION" ]]; then
    echo "Failed to resolve latest release tag from GitHub." >&2
    exit 1
  fi
fi

RAW_VER="${VERSION#v}"
BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"

if [[ "$OS" == "linux" ]]; then
  case "$METHOD" in
    appimage) ASSET="Finnca_${RAW_VER}_amd64.AppImage" ;;
    deb) ASSET="Finnca_${RAW_VER}_amd64.deb" ;;
    rpm) ASSET="Finnca-${RAW_VER}-1.x86_64.rpm" ;;
    *)
      echo "Unsupported Linux --method: $METHOD (use appimage, deb, or rpm)" >&2
      exit 1
      ;;
  esac
else
  if [[ "$ARCH" == "aarch64" ]]; then
    ASSET="Finnca_${RAW_VER}_aarch64.dmg"
  else
    ASSET="Finnca_${RAW_VER}_x64.dmg"
  fi
fi

TMPDIR="$(mktemp -d)"
MOUNT_DIR=""
cleanup() {
  if [[ -n "$MOUNT_DIR" && -d "$MOUNT_DIR" ]]; then
    hdiutil detach "$MOUNT_DIR" -quiet || true
  fi
  rm -rf "$TMPDIR"
}
trap cleanup EXIT

echo "Downloading Finnca ${VERSION} (${ASSET})..."
curl -fsSL -o "${TMPDIR}/${ASSET}" "${BASE_URL}/${ASSET}"
curl -fsSL -o "${TMPDIR}/SHA256SUMS.txt" "${BASE_URL}/SHA256SUMS.txt"

EXPECTED_HASH="$(awk -v name="$ASSET" '$2 == name || $2 == "*" name { print $1 }' "${TMPDIR}/SHA256SUMS.txt" | head -n 1)"
if [[ -z "$EXPECTED_HASH" ]]; then
  echo "Checksum entry for ${ASSET} not found in SHA256SUMS.txt." >&2
  exit 1
fi

ACTUAL_HASH="$(sha256_file "${TMPDIR}/${ASSET}")"
if [[ "$EXPECTED_HASH" != "$ACTUAL_HASH" ]]; then
  echo "SHA-256 verification failed for ${ASSET}!" >&2
  echo "  Expected: ${EXPECTED_HASH}" >&2
  echo "  Actual:   ${ACTUAL_HASH}" >&2
  exit 1
fi
echo "SHA-256 verified."

if [[ "$OS" == "linux" ]]; then
  case "$METHOD" in
    appimage)
      mkdir -p "$HOME/.local/share/finnca" "$HOME/.local/bin" \
        "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/scalable/apps"
      install -m 755 "${TMPDIR}/${ASSET}" "$HOME/.local/share/finnca/Finnca.AppImage"
      ln -sf "$HOME/.local/share/finnca/Finnca.AppImage" "$HOME/.local/bin/finnca"
      if curl -fsSL -o "$HOME/.local/share/icons/hicolor/scalable/apps/finnca.svg" \
        "https://raw.githubusercontent.com/${REPO}/${VERSION}/assets/finnca.svg"; then
        ICON_LINE="Icon=finnca"
      else
        ICON_LINE="Icon=$HOME/.local/share/finnca/Finnca.AppImage"
      fi
      cat >"$HOME/.local/share/applications/finnca.desktop" <<EOF
[Desktop Entry]
Name=Finnca
Comment=Encrypted double-entry accounting ledger
Exec=$HOME/.local/share/finnca/Finnca.AppImage
Terminal=false
Type=Application
Categories=Office;Finance;
StartupWMClass=Finnca
${ICON_LINE}
EOF
      echo "Installed Finnca ${VERSION} to ~/.local/share/finnca/Finnca.AppImage"
      echo "Run 'finnca' (ensure ~/.local/bin is in PATH) or launch from your application menu."
      ;;
    deb)
      sudo dpkg -i "${TMPDIR}/${ASSET}"
      echo "Installed Finnca ${VERSION} (.deb)."
      ;;
    rpm)
      sudo rpm -Uvh "${TMPDIR}/${ASSET}"
      echo "Installed Finnca ${VERSION} (.rpm)."
      ;;
  esac
else
  MOUNT_DIR="${TMPDIR}/mnt"
  mkdir -p "$MOUNT_DIR"
  hdiutil attach "${TMPDIR}/${ASSET}" -mountpoint "$MOUNT_DIR" -nobrowse -quiet
  DEST_DIR="/Applications"
  if [[ ! -w "$DEST_DIR" ]]; then
    DEST_DIR="$HOME/Applications"
    mkdir -p "$DEST_DIR"
  fi
  rm -rf "${DEST_DIR}/Finnca.app"
  cp -R "${MOUNT_DIR}/Finnca.app" "${DEST_DIR}/Finnca.app"
  echo "Installed Finnca ${VERSION} to ${DEST_DIR}/Finnca.app"
fi
