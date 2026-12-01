SHELL := /bin/sh

NODE ?= node
NPX ?= npx --no-install --loglevel=error
COREPACK ?= npx --yes --package=corepack@0.34.7 --loglevel=error -- corepack
YARN ?= $(COREPACK) yarn

RELEASE_VERSION ?= $(shell $(NODE) -p "require('./package.json').version")
PREVIEW_VERSION = $(if $(VERSION),$(VERSION),$(RELEASE_VERSION))

.DEFAULT_GOAL := help

# Hide the recipe lines. Print a message in each target instead.
.SILENT:

.PHONY: help install update check audit fix demo e2e manual-test release \
	release-dry-run pages pack rebuild _test _test-runtime-floor _lint \
	_format-check _typecheck _typecheck-types \
	_demo-bundle-check

help: ## List the main developer targets
	awk 'BEGIN {FS = ":.*## "}; /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install the Node.js dependencies
	echo "Installing Node.js dependencies"
	$(YARN) install --immutable

update: ## Update all dependencies
	echo "Updating dependencies"
	$(YARN) up '*'

check: _format-check _lint _typecheck _typecheck-types _demo-bundle-check _test ## Run formatting, lint, type and unit checks

audit: ## Check dependencies for known vulnerabilities
	echo "Checking dependencies for known vulnerabilities"
	$(YARN) npm audit --recursive --severity moderate

fix: ## Apply formatting and automatic lint fixes
	echo "Formatting files and applying lint fixes"
	$(NPX) prettier --write .
	$(NPX) eslint . --fix

_test:
	echo "Running unit tests"
	$(NODE) --test test/mtp.test.js test/usb.test.js test/browser.test.js test/detect-device.test.js

_test-runtime-floor:
	echo "Running unit tests on the Node.js floor"
	$(NODE) --test test/mtp.test.js test/usb.test.js

_lint:
	echo "Checking lint"
	$(NPX) eslint .

_format-check:
	echo "Checking formatting"
	$(NPX) prettier --check .

_typecheck:
	echo "Checking JavaScript types"
	$(NPX) tsc -p tsconfig.json

_typecheck-types:
	echo "Checking the TypeScript fixture"
	$(NPX) tsc -p tsconfig.types.json

_demo-bundle-check:
	echo "Checking the demo bundle"
	$(NODE) scripts/build-demo.js --check
	cmp -s img/logo.svg _site/img/logo.svg || (echo "_site/img/logo.svg is stale. Run \`make demo\`."; exit 1)

demo: ## Build and serve the browser demo
	echo "Building the browser demo"
	$(NODE) scripts/build-demo.js
	mkdir -p _site/img
	cp img/logo.svg _site/img/logo.svg
	if [ -t 1 ]; then $(NODE) scripts/serve-demo.js; fi

e2e: ## Run browser tests against a physical device
	echo "Running the physical-device E2E suite"
	$(NODE) scripts/e2e.js

manual-test: ## Run the hardware smoke test
	echo "Running the hardware smoke test"
	$(NODE) scripts/manual-test.js

pages: demo

pack:
	echo "Checking the package contents"
	npm pack --dry-run

rebuild:
	echo "Rebuilding the usb module"
	npm rebuild usb

release: ## Tag VERSION=x.y.z on the default branch and publish
	if [ -z "$(VERSION)" ]; then echo "Set VERSION=x.y.z. Example: make release VERSION=0.5.0"; exit 1; fi
	echo "Releasing version $(VERSION)"
	VERSION="$(VERSION)" DRY_RUN="$(DRY_RUN)" bash scripts/release.sh

release-dry-run: ## Preview release steps. Defaults to the package.json version
	echo "Previewing the release of version $(PREVIEW_VERSION)"
	VERSION="$(PREVIEW_VERSION)" DRY_RUN=1 bash scripts/release.sh
