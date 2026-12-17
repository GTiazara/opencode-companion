build-extension-package:
	npm run package
install-extension-vscode:
	code --install-extension *.vsix
install-extension-codium:
	codium --install-extension *.vsix
publish-extension-openvsx:
	npx ovsx publish *.vsix

