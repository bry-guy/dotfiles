case ":$PATH:" in
	*":$HOME/.local/bin:"*) ;;
	*) export PATH="$HOME/.local/bin:$PATH" ;;
esac

if [ "$(uname -s)" = 'Linux' ]; then
	[ -f "$HOME/.antidote/antidote.zsh" ] && source "$HOME/.antidote/antidote.zsh"
elif [ "$(uname -s)" = 'Darwin' ]; then
	if [ -x /opt/homebrew/bin/brew ]; then
		eval "$(/opt/homebrew/bin/brew shellenv)"
	elif [ -x /usr/local/bin/brew ]; then
		eval "$(/usr/local/bin/brew shellenv)"
	fi
	[ -n "${HOMEBREW_PREFIX:-}" ] && [ -f "$HOMEBREW_PREFIX/opt/antidote/share/antidote/antidote.zsh" ] && \
		source "$HOMEBREW_PREFIX/opt/antidote/share/antidote/antidote.zsh"
fi
