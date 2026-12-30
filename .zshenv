# Environment Variables
export LANG="en_US.UTF-8"
export KEYTIMEOUT=1
export PI_LENS_LSP_IDLE_EVICT_MS=300000 # stop idle language servers after 5 minutes, not 20
export CSCOPE_EDITOR=/usr/bin/nvim
export EDITOR=nvim
export VISUAL=nvim
export MANPAGER='nvim +Man!'


if [ -n "$(command -v cargo)" ]; then
		. "$HOME/.cargo/env"
fi

if [ -n "${DEVPOD:-}" ]; then
		export SSH_TTY="DEVPOD"
fi

if [[ -z "$SSH_TTY" && -z "$SSH_AUTH_SOCK" ]]; then
  export SSH_AUTH_SOCK="$HOME/.1password/agent.sock"
fi
