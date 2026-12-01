SHELL := /bin/sh

NODE ?= node
NPX ?= npx --no-install
COREPACK ?= npx --yes --package=corepack@0.34.7 -- corepack
YARN ?= $(COREPACK) yarn

.DEFAULT_GOAL := help

.PHONY: help install update check audit fix demo e2e manual-test release \
	release-dry-run pages pack rebuild _test _test-runtime-floor _lint \
	_format-check _typecheck _typecheck-types \
	_demo-bundle-check

help: ## List the main developer targets
	@awk 'BEGIN {FS = ":.*## "}; /^[a-zA-Z0-9_-]+:.*## / {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install the Node.js dependencies
	$(YARN) install --immutable

update: ## Update all dependencies
	$(YARN) up '*'

check: _format-check _lint _typecheck _typecheck-types _demo-bundle-check _test ## Run formatting, lint, type and unit checks

audit: ## Check dependencies for known vulnerabilities
	$(YARN) npm audit --recursive --severity moderate

fix: ## Apply formatting and automatic lint fixes
	$(NPX) prettier --write .
	$(NPX) eslint . --fix

_test:
	$(NODE) --test test/mtp.test.js test/usb.test.js test/browser.test.js test/detect-device.test.js

_test-runtime-floor:
	$(NODE) --test test/mtp.test.js test/usb.test.js

_lint:
	$(NPX) eslint .

_format-check:
	$(NPX) prettier --check .

_typecheck:
	$(NPX) tsc -p tsconfig.json

_typecheck-types:
	$(NPX) tsc -p tsconfig.types.json

_demo-bundle-check:
	$(NODE) scripts/build-demo.js --check
	cmp -s img/logo.svg _site/img/logo.svg || (echo "_site/img/logo.svg is stale. Run \`make demo\`."; exit 1)

demo: ## Build and serve the browser demo
	$(NODE) scripts/build-demo.js
	mkdir -p _site/img
	cp img/logo.svg _site/img/logo.svg
	if [ -t 1 ]; then $(NODE) scripts/serve-demo.js; fi

e2e: ## Run browser tests against a physical device
	$(NODE) scripts/e2e.js

manual-test: ## Run the hardware smoke test
	$(NODE) scripts/manual-test.js

pages: demo

pack:
	npm pack --dry-run

rebuild:
	npm rebuild usb

release: ## Tag VERSION=x.y.z on the default branch and publish
	@VERSION="$(VERSION)" DRY_RUN="$(DRY_RUN)" bash scripts/release.sh

release-dry-run: ## Preview release steps for VERSION=x.y.z
	@VERSION="$(VERSION)" DRY_RUN=1 bash scripts/release.sh
