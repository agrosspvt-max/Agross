(function () {
    'use strict';

    var TIME_ZONE = 'Asia/Kolkata';
    var FORM_TYPES = [
        ['contact', 'General Contact'], ['dealership', 'Dealership'],
        ['farming', 'Contract or Custom Farming'], ['recruitment', 'Recruitment']
    ];
    var STATUS_LABELS = { 'new': 'New', in_progress: 'In progress', resolved: 'Resolved', shortlisted: 'Shortlisted', rejected: 'Rejected' };
    var GENERAL_STATUSES = ['new', 'in_progress', 'resolved'];
    var EMAIL_LABELS = { pending: 'Pending', accepted: 'Accepted by Brevo', delivered: 'Delivered', failed: 'Failed', unconfirmed: 'Unconfirmed' };
    var ERROR_TEXT = {
        not_configured: 'Email sending is not configured.',
        real_email_disabled_locally: 'Real email is switched off on this computer.',
        network_error: 'Could not reach Brevo.',
        timeout: 'Brevo did not answer in time.',
        unreadable_response: 'Brevo answered, but the answer could not be read.',
        no_message_id: 'Brevo answered without a message ID.',
        interrupted: 'The sending process stopped before the result was known.'
    };

    var csrfToken = null;
    var currentUser = null;

    // ---- small helpers --------------------------------------------------

    function el(tag, attributes, children) {
        var node = document.createElement(tag);
        Object.keys(attributes || {}).forEach(function (key) {
            if (key === 'text') node.textContent = attributes[key];
            else if (key === 'class') node.className = attributes[key];
            else if (attributes[key] !== false && attributes[key] !== null && attributes[key] !== undefined) node.setAttribute(key, attributes[key] === true ? '' : attributes[key]);
        });
        [].concat(children || []).forEach(function (child) {
            node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
        });
        return node;
    }

    function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
        return node;
    }

    var timeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    function formatTime(value) {
        return value ? timeFormat.format(new Date(value)) + ' IST' : '';
    }

    // Compact India-time date and time for tables: "12 Nov 26" and "2:05 pm".
    var shortDateFormat = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, day: 'numeric', month: 'short', year: '2-digit' });
    var shortTimeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: TIME_ZONE, hour: 'numeric', minute: '2-digit', hour12: true });
    function shortDate(value) {
        return shortDateFormat.format(new Date(value));
    }
    function shortTime(value) {
        return shortTimeFormat.format(new Date(value));
    }

    // A short message at the bottom of the screen that goes away by itself.
    var toastNode = null;
    var toastTimer = null;
    function toast(message, milliseconds) {
        if (!toastNode) {
            toastNode = el('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
            document.body.appendChild(toastNode);
        }
        toastNode.textContent = message;
        toastNode.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { toastNode.classList.remove('show'); }, milliseconds || 2000);
    }

    function copyText(value, what) {
        function copied() { toast(what + ' copied'); }
        function fallback() {
            var area = el('textarea', { class: 'copy-buffer', readonly: true, 'aria-hidden': 'true' });
            area.value = value;
            document.body.appendChild(area);
            area.select();
            var ok = false;
            try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
            area.remove();
            if (ok) copied();
            else toast('Could not copy. Select the text and copy it instead.');
        }
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(value).then(copied, fallback);
        else fallback();
    }

    // Shows a value as a button that copies it when clicked.
    function copyButton(value, what) {
        var button = el('button', { type: 'button', class: 'copy', title: 'Click to copy', 'aria-label': value + ', copy ' + what.toLowerCase(), text: value });
        button.addEventListener('click', function () { copyText(value, what); });
        return button;
    }

    var dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
    function today() {
        return dayFormat.format(new Date());
    }
    function addDays(day, count) {
        var date = new Date(day + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() + count);
        return date.toISOString().slice(0, 10);
    }
    function presetRange(preset) {
        var end = today();
        if (preset === 'today') return { from: end, to: end };
        if (preset === '7') return { from: addDays(end, -6), to: end };
        if (preset === '30') return { from: addDays(end, -29), to: end };
        return null;
    }
    function presetFor(from, to) {
        var found = 'custom';
        ['today', '7', '30'].forEach(function (preset) {
            var range = presetRange(preset);
            if (range.from === from && range.to === to) found = preset;
        });
        return from || to ? found : '30';
    }

    function api(path, options) {
        options = options || {};
        var headers = { Accept: 'application/json' };
        var init = { method: options.method || 'GET', credentials: 'same-origin', headers: headers };
        if (options.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(options.body);
        }
        if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
        return fetch('/api/admin/' + path, init).then(function (response) {
            return response.json().catch(function () { return {}; }).then(function (data) {
                if (response.status === 401 && path !== 'login') {
                    window.location.assign('/admin/login?next=' + encodeURIComponent(window.location.pathname + window.location.search));
                } else if (response.status === 403 && data.code === 'password_change_required') {
                    window.location.assign('/admin/password');
                }
                return { ok: response.ok, status: response.status, data: data };
            });
        }).catch(function () {
            return { ok: false, status: 0, data: { message: 'Could not reach the server. Check your connection and try again.' } };
        });
    }

    function badge(kind, label) {
        return el('span', { class: 'badge ' + kind, text: label });
    }

    function showError(container, message, retry) {
        clear(container);
        var box = el('div', { class: 'card' }, [el('p', { class: 'error', role: 'alert', text: message })]);
        if (retry) {
            var button = el('button', { type: 'button', text: 'Try again' });
            button.addEventListener('click', retry);
            box.appendChild(button);
        }
        container.appendChild(box);
    }

    // ---- page shell -----------------------------------------------------

    function buildShell(active) {
        var top = document.getElementById('top');
        clear(top);
        top.appendChild(el('a', { class: 'brand', href: '/admin' }, [el('img', { src: '/assets/agross-logo.png', alt: '' }), 'Agross Admin']));
        var links = [];
        if (can('enquiries')) {
            links.push(el('a', { href: '/admin', 'aria-current': active === 'overview' ? 'page' : false, text: 'Overview' }));
            links.push(el('a', { href: '/admin/enquiries', 'aria-current': active === 'inbox' || active === 'enquiry' ? 'page' : false, text: 'Enquiries' }));
        }
        if (can('products_edit')) {
            links.push(el('a', { href: '/admin/products', 'aria-current': active === 'products' || active === 'product-edit' ? 'page' : false, text: 'Products' }));
        }
        if (can('recruitment')) {
            links.push(el('a', { href: '/admin/recruiting', 'aria-current': active === 'recruiting' ? 'page' : false, text: 'Recruiting' }));
        }
        if (can('accounts')) {
            links.push(el('a', { href: '/admin/analytics', 'aria-current': active === 'analytics' ? 'page' : false, text: 'Analytics' }));
        }
        var nav = el('nav', {}, links);
        top.appendChild(nav);
        var signOut = el('button', { type: 'button', text: 'Sign out' });
        signOut.addEventListener('click', function () {
            api('logout', { method: 'POST', body: {} }).then(function () { window.location.assign('/admin/login'); });
        });
        var who = [currentUser.displayName];
        if (can('enquiries') && can('recruitment')) who.push(binLink(active));
        who.push(signOut);
        top.appendChild(el('div', { class: 'who' }, who));
    }

    // A trash-bin icon beside the user's name, before Sign out, that opens the Recruitment Bin.
    // It is a real link, so it works with a keyboard and a touch screen, and it has a text label for screen readers.
    function binLink(active) {
        var link = el('a', { class: 'bin-link', href: '/admin/bin', 'aria-label': 'Recruitment Bin', title: 'Recruitment Bin', 'aria-current': active === 'bin' ? 'page' : false });
        var ns = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '20');
        svg.setAttribute('height', '20');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        ['M3 6h18', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'].forEach(function (d) {
            var path = document.createElementNS(ns, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
        });
        link.appendChild(svg);
        return link;
    }

    var BIN_MESSAGE = 'Application moved to the Recruitment Bin. It will be deleted after 30 days.';
    // Delete, offered with the statuses of General Contact, Dealership and Farming enquiries (not applications, which go to the Bin).
    var DELETE = 'delete';
    var DELETE_HINT = 'Deletes this enquiry permanently, with its notes and email history. It cannot be restored. It still counts as received on the Overview.';
    var BIN_HINT = 'Rejected applications move to the Recruitment Bin and are deleted after 30 days. You can restore one from the Bin until then. The applicant is not emailed.';

    function daysLeft(value) {
        var days = Math.ceil((new Date(value).getTime() - Date.now()) / 86400000);
        if (days <= 0) return 'less than a day left';
        return days === 1 ? '1 day left' : days + ' days left';
    }

    function can(permission) {
        return Boolean(currentUser && currentUser.permissions && currentUser.permissions.indexOf(permission) !== -1);
    }

    function start(active, run) {
        api('me').then(function (result) {
            if (!result.ok) return;
            csrfToken = result.data.csrfToken;
            currentUser = result.data.user;
            buildShell(active);
            run(document.getElementById('main'));
        });
    }

    // ---- sign in and password ---------------------------------------------

    function loginPage() {
        var form = document.getElementById('login-form');
        var message = document.getElementById('login-error');
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            var button = form.querySelector('button');
            button.disabled = true;
            message.hidden = true;
            api('login', { method: 'POST', body: { username: form.username.value, password: form.password.value } }).then(function (result) {
                if (result.ok) {
                    var next = new URLSearchParams(window.location.search).get('next') || '';
                    var safe = /^\/admin(\/[A-Za-z0-9\-\/]*)?$/.test(next) ? next : '/admin';
                    window.location.assign(result.data.user.mustChangePassword ? '/admin/password' : safe);
                    return;
                }
                message.textContent = result.data.message || 'Sign in failed.';
                message.hidden = false;
                form.password.value = '';
                button.disabled = false;
            });
        });
    }

    function passwordPage() {
        start('password', function (main) {
            clear(main);
            main.appendChild(el('h1', { text: 'Change password' }));
            if (currentUser.mustChangePassword) {
                main.appendChild(el('p', { class: 'note', text: 'Choose a new password before you continue.' }));
            }
            var message = el('p', { class: 'error', role: 'alert', hidden: true });
            var form = el('form', { class: 'card form narrow', novalidate: true }, [
                el('label', {}, ['Current password', el('input', { name: 'current', type: 'password', autocomplete: 'current-password', required: true })]),
                el('label', {}, ['New password (at least 12 characters)', el('input', { name: 'next', type: 'password', autocomplete: 'new-password', required: true })]),
                el('label', {}, ['Repeat new password', el('input', { name: 'again', type: 'password', autocomplete: 'new-password', required: true })]),
                message,
                el('button', { type: 'submit', class: 'primary', text: 'Save new password' })
            ]);
            form.addEventListener('submit', function (event) {
                event.preventDefault();
                message.hidden = true;
                if (form.next.value !== form.again.value) {
                    message.textContent = 'The new passwords do not match.';
                    message.hidden = false;
                    return;
                }
                api('change-password', { method: 'POST', body: { currentPassword: form.current.value, newPassword: form.next.value } }).then(function (result) {
                    if (result.ok) {
                        window.location.assign('/admin');
                    } else {
                        message.textContent = result.data.message || 'The password could not be changed.';
                        message.hidden = false;
                    }
                });
            });
            main.appendChild(form);
        });
    }

    function columnFilters() {
        var openMenu = null;

        function closeMenu() {
            if (!openMenu) return;
            openMenu.menu.remove();
            openMenu.button.setAttribute('aria-expanded', 'false');
            document.removeEventListener('mousedown', clickOutside, true);
            document.removeEventListener('touchstart', clickOutside, true);
            window.removeEventListener('scroll', placeMenu, true);
            window.removeEventListener('resize', placeMenu);
            openMenu = null;
        }
        function clickOutside(event) {
            if (openMenu && !openMenu.menu.contains(event.target) && !openMenu.button.contains(event.target)) closeMenu();
        }
        function placeMenu() {
            if (!openMenu) return;
            var place = openMenu.button.getBoundingClientRect();
            var menu = openMenu.menu;
            menu.style.top = Math.round(Math.min(place.bottom + 4, Math.max(8, window.innerHeight - menu.offsetHeight - 8))) + 'px';
            menu.style.left = Math.round(Math.max(8, Math.min(place.left, window.innerWidth - menu.offsetWidth - 8))) + 'px';
        }

        function headingFilter(label, valueText, active, build) {
            var button = el('button', {
                type: 'button', class: 'column-filter' + (active ? ' active' : ''), 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
                'aria-label': label + (valueText ? ': ' + valueText : '') + '. Filter by ' + label
            }, [
                el('span', { class: 'column-filter-label' }, [label, el('span', { class: 'column-filter-arrow', 'aria-hidden': 'true', text: ' ▾' })]),
                valueText ? el('span', { class: 'column-filter-value', text: valueText, title: valueText }) : ''
            ]);
            button.addEventListener('click', function () {
                if (openMenu && openMenu.button === button) { closeMenu(); return; }
                closeMenu();
                var menu = el('div', { class: 'column-filter-menu', role: 'dialog', 'aria-label': 'Filter by ' + label });
                build(menu);
                menu.addEventListener('keydown', function (event) {
                    if (event.key === 'Escape') { event.preventDefault(); closeMenu(); button.focus(); return; }
                    var items = Array.prototype.slice.call(menu.querySelectorAll('.column-filter-option'));
                    var at = items.indexOf(document.activeElement);
                    if (at < 0) return;
                    if (event.key === 'ArrowDown') { event.preventDefault(); items[Math.min(at + 1, items.length - 1)].focus(); }
                    else if (event.key === 'ArrowUp') { event.preventDefault(); items[Math.max(at - 1, 0)].focus(); }
                });
                menu.addEventListener('focusout', function (event) {
                    if (event.relatedTarget && !menu.contains(event.relatedTarget) && event.relatedTarget !== button) closeMenu();
                });
                document.body.appendChild(menu);
                button.setAttribute('aria-expanded', 'true');
                openMenu = { button: button, menu: menu };
                placeMenu();
                document.addEventListener('mousedown', clickOutside, true);
                document.addEventListener('touchstart', clickOutside, true);
                window.addEventListener('scroll', placeMenu, true);
                window.addEventListener('resize', placeMenu);
                var focus = menu.querySelector('input:not([disabled]), select, [aria-checked="true"], [aria-pressed="true"]') || menu.querySelector('.column-filter-option');
                if (focus) focus.focus();
            });
            return button;
        }

        return { heading: headingFilter, close: closeMenu };
    }

    function dateColumnMenu(menu, state, setFilter) {
        var preset = el('select', { 'aria-label': 'Date range' }, [
            el('option', { value: 'today', text: 'Today' }), el('option', { value: '7', text: 'Last 7 days' }),
            el('option', { value: '30', text: 'Last 30 days' }), el('option', { value: 'all', text: 'All dates' }),
            el('option', { value: 'custom', text: 'Custom range' })
        ]);
        var fromInput = el('input', { type: 'date', value: state.from });
        var toInput = el('input', { type: 'date', value: state.to });
        var show = el('button', { type: 'submit', class: 'primary', text: 'Show' });
        var problem = el('p', { class: 'error', role: 'alert', hidden: true });
        preset.value = !state.from && !state.to ? 'all' : presetFor(state.from, state.to);
        function sync() {
            var custom = preset.value === 'custom';
            fromInput.disabled = toInput.disabled = show.disabled = !custom;
            if (preset.value === 'all') { fromInput.value = toInput.value = ''; }
            else if (!custom) {
                var range = presetRange(preset.value);
                fromInput.value = range.from;
                toInput.value = range.to;
            }
        }
        preset.addEventListener('change', function () {
            sync();
            if (preset.value === 'custom') { fromInput.focus(); return; }
            setFilter({ from: fromInput.value, to: toInput.value });
        });
        var form = el('form', { class: 'column-filter-form' }, [
            el('label', {}, ['Dates', preset]),
            el('label', {}, ['From', fromInput]),
            el('label', {}, ['To', toInput]),
            el('div', { class: 'buttons' }, [show]),
            problem
        ]);
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (!fromInput.value || !toInput.value) { problem.textContent = 'Choose both dates.'; problem.hidden = false; return; }
            if (fromInput.value > toInput.value) { problem.textContent = 'Choose a start date that is not after the end date.'; problem.hidden = false; return; }
            setFilter({ from: fromInput.value, to: toInput.value });
        });
        sync();
        menu.appendChild(form);
    }

    // ---- date filter shared by Overview and Enquiries ------------------------

    function dateFilter(from, to, onApply) {
        var preset = el('select', { name: 'preset' }, [
            el('option', { value: 'today', text: 'Today' }), el('option', { value: '7', text: 'Last 7 Days' }),
            el('option', { value: '30', text: 'Last 30 Days' }), el('option', { value: 'custom', text: 'Custom range' })
        ]);
        var fromInput = el('input', { type: 'date', name: 'from', value: from });
        var toInput = el('input', { type: 'date', name: 'to', value: to });
        preset.value = presetFor(from, to);
        function sync() {
            var custom = preset.value === 'custom';
            fromInput.disabled = !custom;
            toInput.disabled = !custom;
            if (!custom) {
                var range = presetRange(preset.value);
                fromInput.value = range.from;
                toInput.value = range.to;
            }
        }
        preset.addEventListener('change', function () { sync(); if (preset.value !== 'custom') onApply(); });
        fromInput.addEventListener('change', onApply);
        toInput.addEventListener('change', onApply);
        sync();
        return {
            nodes: [el('label', {}, ['Date', preset]), el('label', {}, ['From', fromInput]), el('label', {}, ['To', toInput])],
            value: function () { return { from: fromInput.value, to: toInput.value }; }
        };
    }

    function rangeText(from, to) {
        return from === to ? 'Showing ' + from + ' (India Standard Time).' : 'Showing ' + from + ' to ' + to + ' (India Standard Time).';
    }

    // ---- overview ------------------------------------------------------------------

    function overviewPage() {
        start('overview', function (main) {
            var params = new URLSearchParams(window.location.search);
            var range = presetRange('30');
            var from = params.get('from') || range.from;
            var to = params.get('to') || range.to;
            var results = el('div', {}, [el('p', { class: 'note', text: 'Loading…' })]);
            var note = el('p', { class: 'range-note' });
            var filter = dateFilter(from, to, load);

            clear(main);
            main.appendChild(el('h1', { text: 'Overview' }));
            main.appendChild(el('div', { class: 'filters' }, filter.nodes));
            main.appendChild(note);
            main.appendChild(results);

            function link(extra) {
                var value = filter.value();
                var query = new URLSearchParams({ from: value.from, to: value.to });
                Object.keys(extra || {}).forEach(function (key) { query.set(key, extra[key]); });
                return '/admin/enquiries?' + query.toString();
            }

            function tile(label, value, href, hint) {
                return el('a', { class: 'tile', href: href }, [
                    el('div', { class: 'label', text: label }),
                    el('div', { class: 'value', text: String(value) }),
                    el('div', { class: 'hint', text: hint })
                ]);
            }

            function load() {
                var value = filter.value();
                if (!value.from || !value.to || value.from > value.to) {
                    showError(results, 'Choose a start date that is not after the end date.');
                    return;
                }
                window.history.replaceState(null, '', '/admin?from=' + value.from + '&to=' + value.to);
                note.textContent = rangeText(value.from, value.to);
                clear(results).appendChild(el('p', { class: 'note', text: 'Loading…' }));
                api('overview?from=' + value.from + '&to=' + value.to).then(function (result) {
                    if (!result.ok) {
                        showError(results, result.data.message || 'The overview could not be loaded.', load);
                        return;
                    }
                    var data = result.data;
                    clear(results);
                    results.appendChild(el('div', { class: 'tiles' }, [
                        tile('Total submissions', data.total, link(), 'Open the active inbox'),
                        tile('New enquiries', data.new, link({ status: 'new' }), 'Open New enquiries')
                    ]));
                    if (data.rejected) {
                        results.appendChild(el('p', { class: 'note', text: data.rejected + (data.rejected === 1 ? ' application was' : ' applications were') + ' rejected. Rejected applications stay in the Recruitment Bin for 30 days and are then deleted, but they still count as submissions received.' }));
                    }
                    var card = el('div', { class: 'card' }, [el('h2', { text: 'Submissions by form type' })]);
                    card.appendChild(el('div', { class: 'form-tiles' }, data.byForm.map(function (row) {
                        return tile(row.title, row.count, link({ form: row.type }), row.rejected ? row.active + ' active · ' + row.rejected + ' rejected' : 'Open ' + row.title);
                    })));
                    results.appendChild(card);
                    if (data.total === 0) results.appendChild(el('p', { class: 'note', text: 'No enquiries were saved in this period.' }));
                });
            }
            load();
        });
    }

    function analyticsPage() {
        start('analytics', function (main) {
            var days = el('select', {}, [
                el('option', { value: 'realtime', text: 'Last 30 minutes' }),
                el('option', { value: '1', text: 'Last 1 day' }),
                el('option', { value: '7', text: 'Last 7 days' }),
                el('option', { value: '30', text: 'Last 30 days' })
            ]);
            var results = el('div', { class: 'stack' });
            var latestLoad = 0;
            // One countdown for the report and one for the page list, so neither stops the other.
            var countdowns = { report: null, pages: null };
            var numbers = new Intl.NumberFormat('en-IN');
            var dates = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
            clear(main);
            main.appendChild(el('h1', { text: 'Analytics' }));
            main.appendChild(el('div', { class: 'filters' }, [el('label', {}, ['Date range', days])]));
            main.appendChild(results);
            days.addEventListener('change', function () { load(true); });
            load();

            function tile(label, count, hint) {
                return el('div', { class: 'tile' }, [
                    el('div', { class: 'label', text: label }),
                    el('div', { class: 'value', text: numbers.format(count) }),
                    el('div', { class: 'note', text: hint })
                ]);
            }

            function table(title, headings, rows) {
                var card = el('section', { class: 'card' }, [el('h2', { text: title })]);
                if (!rows.length) {
                    card.appendChild(el('p', { class: 'note', text: 'No data for this date range.' }));
                    return card;
                }
                var head = el('tr', {}, headings.map(function (label) {
                    return el('th', { scope: 'col', text: label });
                }));
                var body = rows.map(function (row) {
                    return el('tr', {}, row.map(function (value, i) {
                        return el('td', { 'data-label': headings[i], text: value });
                    }));
                });
                card.appendChild(el('table', { 'aria-label': title }, [el('thead', {}, [head]), el('tbody', {}, body)]));
                return card;
            }

            function locationName(name) {
                return !name || name === '(not set)' ? 'Unknown' : name;
            }

            function pageViewsTile(data, range, panel) {
                var count = el('span', { class: 'value', text: data.totals.pageViews == null ? '—' : numbers.format(data.totals.pageViews) });
                var toggle = el('button', {
                    type: 'button', class: 'tile analytics-page-views',
                    'aria-expanded': 'false', 'aria-controls': panel.id
                }, [
                    el('span', { class: 'label', text: 'Page views' }),
                    count,
                    el('span', { class: 'note', text: 'Includes repeat page views' }),
                    el('span', { class: 'hint', text: 'View pages' })
                ]);
                var hint = toggle.lastElementChild;
                var url = 'analytics?view=pages&days=' + range;
                if (range !== 'realtime') {
                    var end = range === '1' ? data.windowEnd : data.daily.at(-1).date;
                    url += '&windowEnd=' + encodeURIComponent(end);
                }

                function loadPages() {
                    stopCountdown('pages');
                    clear(panel).appendChild(el('p', { class: 'note', role: 'status', text: 'Loading pages…' }));
                    api(url).then(function (result) {
                        if (!panel.isConnected) return;
                        if (!result.ok || !result.data.pages) {
                            var message = result.data.message || 'The page breakdown could not be loaded.';
                            if (!result.data.retryAfter) return showError(panel, message, loadPages);
                            // Same countdown as the report: Try again stays disabled until Retry-After passes.
                            var again = el('button', { type: 'button', text: 'Try again' });
                            again.addEventListener('click', loadPages);
                            clear(panel).appendChild(el('div', { class: 'card' }, [waitNote('error', message, result.data.retryAfter, again, 'pages'), again]));
                            return;
                        }
                        var report = result.data;
                        if (data.totals.pageViews == null && report.pageViews != null) count.textContent = numbers.format(report.pageViews);
                        var card = table('Page views by page', ['Page', 'Active users', 'Views'], report.pages.map(function (row) {
                            return [locationName(row.page), numbers.format(row.activeUsers), numbers.format(row.pageViews)];
                        }));
                        var notes = [];
                        if (report.rowCount > report.pages.length) notes.push('Showing the ' + report.pages.length + ' most-viewed pages.');
                        if (range === 'realtime') notes.push('Last 30 minutes as of ' + formatTime(report.fetchedAt) + '.');
                        if (range === 'realtime' && report.pages.some(function (row) { return row.page === 'Agross'; })) {
                            notes.push('Views recorded with the shared “Agross” title appear together.');
                        }
                        if (notes.length) card.appendChild(el('p', { class: 'note', text: notes.join(' ') }));
                        clear(panel).appendChild(card);
                    });
                }

                toggle.addEventListener('click', function () {
                    panel.hidden = !panel.hidden;
                    toggle.setAttribute('aria-expanded', String(!panel.hidden));
                    hint.textContent = panel.hidden ? 'View pages' : 'Hide pages';
                    if (!panel.hidden && !panel.firstChild) loadPages();
                });
                return toggle;
            }

            function render(data, range, keepPagesOpen) {
                clear(results);
                if (!data.configured) {
                    results.appendChild(el('div', { class: 'card' }, [
                        el('p', { class: 'note', text: 'Google Analytics setup is pending. Connect the Agross GA4 property to view reports.' })
                    ]));
                    return;
                }
                var realtime = range === 'realtime';
                var lastDay = range === '1';
                var shortRange = realtime || lastDay;
                var pages = el('div', { id: 'analytics-page-breakdown', class: 'analytics-pages', hidden: true });
                var pageViews = pageViewsTile(data, range, pages);
                var tiles = shortRange ? [
                    tile('Active users', data.totals.activeUsers, 'Distinct active users measured by GA4')
                ] : [
                    tile('Visitors', data.totals.visitors, 'Distinct visitors measured by GA4'),
                    tile('Visits', data.totals.visits, 'Includes repeat visits')
                ];
                results.appendChild(el('div', { class: 'tiles analytics-totals' }, [...tiles, pageViews]));
                var period = 'Last 30 minutes';
                if (lastDay) period = '24 hours ending ' + formatTime(data.windowEnd) + ' · Recent data may still be processing';
                if (!shortRange) {
                    var through = data.stale ? dates.format(new Date(data.daily.at(-1).date + 'T00:00:00Z')) : 'yesterday';
                    period = 'Through ' + through + (data.timeZone ? ' · ' + data.timeZone : '');
                }
                var fetched = el('p', { class: 'range-note', text: period + ' · Last successful fetch: ' + formatTime(data.fetchedAt) + '.' });
                results.appendChild(fetched);
                results.appendChild(pages);
                if (keepPagesOpen) pageViews.click();
                if (data.stale) {
                    var notice = data.notice || { message: 'Google Analytics could not refresh this report.' };
                    var again = retryButton();
                    results.appendChild(el('div', { class: 'analytics-notice' }, [
                        waitNote('note', notice.message + ' Showing the last successful report.', notice.retryAfter, again), again
                    ]));
                }
                if (shortRange) {
                    if (!data.totals.activeUsers && !data.totals.pageViews) {
                        results.appendChild(el('div', { class: 'card', text: 'No traffic has been reported for this time range.' }));
                    }
                    if (realtime) results.appendChild(el('div', {}, [retryButton('Refresh')]));
                    return;
                }
                if (!data.totals.visitors && !data.totals.visits && !data.totals.pageViews) {
                    results.appendChild(el('div', { class: 'card', text: 'No traffic has been reported for this date range.' }));
                    return;
                }
                var max = Math.max(1, ...data.daily.map(function (row) { return row.visits; }));
                var trend = el('section', { class: 'card' }, [el('h2', { text: 'Daily visits' })]);
                trend.appendChild(el('div', { class: 'analytics-chart', 'aria-hidden': 'true' }, data.daily.map(function (row) {
                    return el('meter', { min: 0, max: max, value: row.visits, title: row.date + ' · ' + numbers.format(row.visits) + ' visits' });
                })));
                trend.appendChild(el('details', { class: 'analytics-daily' }, [
                    el('summary', { text: 'View daily counts' }),
                    table('Daily traffic', ['Date', 'Visitors', 'Visits'], data.daily.map(function (row) {
                        return [dates.format(new Date(row.date + 'T00:00:00Z')), numbers.format(row.visitors), numbers.format(row.visits)];
                    }))
                ]));
                results.appendChild(trend);
                results.appendChild(table('Traffic sources', ['Source / medium', 'Visits'], data.sources.map(function (row) {
                    var source = row.source === '(direct) / (none)' ? 'Direct / unknown' : locationName(row.source);
                    return [source, numbers.format(row.visits)];
                })));
                results.appendChild(el('div', { class: 'detail analytics-locations' }, [
                    table('Top countries', ['Country', 'Visitors'], data.countries.map(function (row) {
                        return [locationName(row.country), numbers.format(row.visitors)];
                    })),
                    table('Top regions', ['Region', 'Country', 'Visitors'], data.regions.map(function (row) {
                        return [locationName(row.region), locationName(row.country), numbers.format(row.visitors)];
                    }))
                ]));
            }

            function retryButton(label) {
                var button = el('button', { type: 'button', text: label || 'Try again' });
                button.addEventListener('click', function () { load(true); });
                return button;
            }

            // A message with a live "Try again in N s." countdown from Retry-After. The button stays
            // disabled until it ends. Nothing reloads by itself: the owner presses Try again.
            function waitNote(kind, message, seconds, button, name) {
                name = name || 'report';
                stopCountdown(name);
                var left = el('span', { 'aria-live': 'off' });
                var note = el('p', { class: kind, role: kind === 'error' ? 'alert' : 'status' }, [message + ' ', left]);
                var until = Date.now() + (seconds || 0) * 1000;
                function tick() {
                    var remaining = Math.ceil((until - Date.now()) / 1000);
                    if (remaining > 0) {
                        left.textContent = 'Try again in ' + remaining + ' s.';
                        button.disabled = true;
                    } else {
                        stopCountdown(name);
                        left.textContent = seconds ? 'You can try again now.' : '';
                        button.disabled = false;
                    }
                }
                tick();
                if (seconds > 0) countdowns[name] = setInterval(tick, 1000);
                return note;
            }

            function stopCountdown(name) {
                if (countdowns[name]) clearInterval(countdowns[name]);
                countdowns[name] = null;
            }

            function load(preserveBreakdown) {
                var request = ++latestLoad;
                var range = days.value;
                var keepPagesOpen = preserveBreakdown === true && results.querySelector('.analytics-page-views[aria-expanded="true"]');
                stopCountdown('report');
                stopCountdown('pages');
                clear(results).appendChild(el('p', { class: 'note', role: 'status', text: 'Loading traffic…' }));
                api('analytics?days=' + range).then(function (result) {
                    if (request !== latestLoad) return;
                    if (result.ok) return render(result.data, range, keepPagesOpen);
                    var message = result.data.message || 'Traffic reports could not be loaded.';
                    if (!result.data.retryAfter) return showError(results, message, load);
                    var again = retryButton();
                    clear(results).appendChild(el('div', { class: 'card' }, [waitNote('error', message, result.data.retryAfter, again), again]));
                });
            }
        });
    }

    // ---- inbox ---------------------------------------------------------------------

    function resumeActions(enquiryId) {
        var url = '/api/admin/enquiry-resume?id=' + encodeURIComponent(enquiryId);
        return el('div', { class: 'buttons' }, [
            el('a', { href: url + '&view=1', target: '_blank', rel: 'noopener noreferrer', text: 'View PDF' }),
            el('a', { href: url, download: true, text: 'Download' })
        ]);
    }

    function inboxPage() {
        start('inbox', function (main) {
            var params = new URLSearchParams(window.location.search);
            // Rejected applications are no longer listed here: they are in the Recruitment Bin.
            if (params.get('status') === 'rejected' && can('recruitment')) { window.location.replace('/admin/bin'); return; }
            var defaults = presetRange('30');
            var from = params.has('from') || params.has('to') ? (params.get('from') || '') : defaults.from;
            var to = params.has('from') || params.has('to') ? (params.get('to') || '') : defaults.to;
            var page = Math.max(1, Number(params.get('page')) || 1);
            var latestLoad = 0;

            // Every filter is set from its column heading; the values are kept here and in the address bar.
            // Email and q have no heading: a link (from the Overview, say) can still set them, and they are shown above the table.
            var state = {
                from: from, to: to,
                form: params.get('form') || '', role: params.get('role') || '', status: params.get('status') || '',
                name: params.get('name') || '', contact: params.get('contact') || '',
                email: params.get('email') || '', q: params.get('q') || ''
            };
            var FILTER_KEYS = ['from', 'to', 'form', 'role', 'status', 'name', 'contact', 'email', 'q'];
            var note = el('p', { class: 'range-note' });
            var results = el('div', {});
            clear(main);
            main.appendChild(el('h1', { text: 'Enquiries' }));
            main.appendChild(note);
            main.appendChild(results);

            function setFilter(changes) {
                closeMenu();
                Object.keys(changes).forEach(function (key) { state[key] = changes[key]; });
                page = 1;
                load();
            }

            function currentQuery() {
                var query = new URLSearchParams();
                FILTER_KEYS.forEach(function (key) { if (state[key]) query.set(key, state[key]); });
                // All dates: an empty From is kept so the choice survives a reload (no dates at all means the last 30 days).
                if (!state.from && !state.to) query.set('from', '');
                return query;
            }

            function isFiltered() {
                var defaults = presetRange('30');
                return ['form', 'role', 'status', 'name', 'contact', 'email', 'q'].some(function (key) { return state[key]; }) ||
                    state.from !== defaults.from || state.to !== defaults.to;
            }

            function showNote() {
                clear(note).appendChild(document.createTextNode(state.from ? rangeText(state.from, state.to || state.from) : 'Showing all dates.'));
                var extras = [];
                if (state.email) extras.push(['email', 'Email: ' + (EMAIL_LABELS[state.email] || state.email)]);
                if (state.q) extras.push(['q', 'Search: ' + state.q]);
                extras.forEach(function (pair) {
                    var chip = el('button', { type: 'button', class: 'filter-chip', 'aria-label': 'Remove the filter ' + pair[1] }, [pair[1], el('span', { 'aria-hidden': 'true', text: ' ×' })]);
                    chip.addEventListener('click', function () { var change = {}; change[pair[0]] = ''; setFilter(change); });
                    note.appendChild(chip);
                });
                if (isFiltered()) note.appendChild(el('a', { class: 'clear-filters', href: '/admin/enquiries', text: 'Clear all filters' }));
            }

            function load() {
                var loadId = ++latestLoad;
                if (state.from && state.to && state.from > state.to) {
                    showError(results, 'Choose a start date that is not after the end date.');
                    return;
                }
                var query = currentQuery();
                var shown = new URLSearchParams(query);
                if (page > 1) shown.set('page', String(page));
                window.history.replaceState(null, '', '/admin/enquiries' + (shown.toString() ? '?' + shown.toString() : ''));
                showNote();
                query.set('page', String(page));
                clear(results).appendChild(el('p', { class: 'note', text: 'Loading…' }));
                api('enquiries?' + query.toString()).then(function (result) {
                    if (loadId !== latestLoad) return;
                    if (!result.ok) {
                        showError(results, result.data.message || 'The enquiries could not be loaded.', load);
                        return;
                    }
                    render(result.data);
                });
            }

            function render(data) {
                closeMenu();
                clear(results);
                openEditor = null; // the previous list, and any editor in it, is gone
                var options = data.options;
                var showRole = can('recruitment') && (data.showAttachments || Boolean(state.role));
                var defaultDates = presetRange('30');
                var datesChanged = state.from !== defaultDates.from || state.to !== defaultDates.to;
                var headings = [
                    // The usual last 30 days are not spelled out in the heading; the line above the table says them.
                    headingFilter('Submitted', datesChanged ? dateText() : '', datesChanged, dateMenu),
                    headingFilter('Form', labelOf(options.forms, state.form), Boolean(state.form), function (menu) { listMenu(menu, options.forms, 'form'); }),
                    headingFilter('Name or company', state.name, Boolean(state.name), function (menu) { searchMenu(menu, 'name', 'Name or company'); }),
                    headingFilter('Contact', state.contact, Boolean(state.contact), function (menu) { searchMenu(menu, 'contact', 'Phone number or email'); })
                ];
                if (showRole) headings.push(headingFilter('Applied for', state.role, Boolean(state.role), function (menu) { listMenu(menu, options.roles, 'role'); }));
                headings.push(headingFilter('Status', state.status ? STATUS_LABELS[state.status] || state.status : '', Boolean(state.status), function (menu) { statusMenu(menu, options.statuses); }));

                var body = el('tbody');
                data.items.forEach(function (item) {
                    var detail = '/admin/enquiries/' + item.id;
                    var cells = [
                        el('td', { 'data-label': 'Submitted', title: formatTime(item.createdAt) }, [shortDate(item.createdAt), el('small', { text: shortTime(item.createdAt) })]),
                        el('td', { 'data-label': 'Form', text: item.formTitle }),
                        el('td', {}, [el('a', { href: detail, text: item.name }), item.company && item.company !== item.name ? el('small', { text: item.company }) : '']),
                        el('td', { 'data-label': 'Contact', class: 'contact-cell' }, [
                            item.phone ? copyButton(item.phone, 'Phone number') : '',
                            item.email ? copyButton(item.email, 'Email address') : ''
                        ])
                    ];
                    if (showRole) cells.push(appliedForCell(item));
                    var row = el('tr', {}, cells);
                    row.appendChild(statusCell(item, row, headings.length));
                    body.appendChild(row);
                });
                if (!data.items.length) {
                    // The headings stay, so the filters that found nothing can be changed right here.
                    var cell = el('td', { colspan: headings.length, class: 'empty-cell' }, [el('p', { class: 'note', text: 'No enquiries match these filters.' })]);
                    if (isFiltered()) cell.appendChild(el('a', { class: 'button', href: '/admin/enquiries', text: 'Clear all filters' }));
                    body.appendChild(el('tr', {}, [cell]));
                }
                results.appendChild(el('table', { class: 'inbox-table' }, [
                    el('thead', {}, [el('tr', {}, headings.map(function (heading) {
                        return el('th', { scope: 'col', class: 'filter-heading' }, [heading]);
                    }))]),
                    body
                ]));
                if (!data.items.length) return;
                var first = (data.page - 1) * data.pageSize + 1;
                var last = first + data.items.length - 1;
                var prev = el('button', { type: 'button', text: 'Previous', disabled: data.page <= 1 });
                var next = el('button', { type: 'button', text: 'Next', disabled: last >= data.total });
                prev.addEventListener('click', function () { page = data.page - 1; load(); });
                next.addEventListener('click', function () { page = data.page + 1; load(); });
                results.appendChild(el('div', { class: 'pager' }, [el('span', { class: 'note', text: 'Showing ' + first + '–' + last + ' of ' + data.total }), el('div', { class: 'buttons' }, [prev, next])]));
            }

            function reloadList() { load(); }

            function labelOf(options, value) {
                if (!value) return '';
                var found = options.filter(function (option) { return option.value === value; })[0];
                return found ? found.label : value;
            }

            var dayFormat = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
            function dayText(value) { return dayFormat.format(new Date(value + 'T00:00:00Z')); }
            function dateText() {
                if (!state.from && !state.to) return 'All dates';
                var preset = presetFor(state.from, state.to);
                if (preset === 'today') return 'Today';
                if (preset === '7') return 'Last 7 days';
                if (preset === '30') return 'Last 30 days';
                if (!state.to || state.from === state.to) return dayText(state.from || state.to);
                if (!state.from) return 'Until ' + dayText(state.to);
                return dayText(state.from) + ' – ' + dayText(state.to);
            }

            // ---- filters in the column headings ----
            // Each heading is a button that opens a small panel under it: a list to choose from (with how many enquiries
            // each choice shows), a search box, or the dates. The panel is placed on the page, not in the table, so the
            // table's rounded corners never cut it off. On a phone the headings show as a row of buttons above the cards.
            var filters = columnFilters();
            var headingFilter = filters.heading;
            var closeMenu = filters.close;

            // A list of values with counts. Choosing a form other than Recruitment also drops the Applied for choice.
            function listMenu(menu, options, key) {
                [{ value: '', label: 'All', count: null }].concat(options).forEach(function (option) {
                    var item = el('button', { type: 'button', role: 'menuitemradio', class: 'column-filter-option', 'aria-checked': String(option.value === state[key]) }, [
                        el('span', { text: option.label }),
                        option.count === null ? '' : el('span', { class: 'count', text: String(option.count) })
                    ]);
                    item.addEventListener('click', function () {
                        var change = {};
                        change[key] = option.value;
                        if (key === 'form' && option.value && option.value !== 'recruitment') change.role = '';
                        setFilter(change);
                    });
                    menu.appendChild(item);
                });
                if (!options.length) menu.appendChild(el('p', { class: 'note', text: 'Nothing to choose from with these filters.' }));
            }

            function statusMenu(menu, statuses) {
                listMenu(menu, statuses.map(function (status) { return { value: status.value, label: STATUS_LABELS[status.value] || status.value, count: status.count }; }), 'status');
                if (can('recruitment')) {
                    menu.appendChild(el('a', { class: 'column-filter-option', href: '/admin/bin' }, [el('span', { text: 'Rejected' }), el('span', { class: 'count', text: 'Recruitment Bin' })]));
                }
            }

            function searchMenu(menu, key, label) {
                var input = el('input', { type: 'search', value: state[key], placeholder: label, maxlength: 100, 'aria-label': 'Search by ' + label });
                var buttons = [el('button', { type: 'submit', class: 'primary', text: 'Search' })];
                if (state[key]) {
                    var clearButton = el('button', { type: 'button', text: 'Clear' });
                    clearButton.addEventListener('click', function () { var change = {}; change[key] = ''; setFilter(change); });
                    buttons.push(clearButton);
                }
                var form = el('form', { class: 'column-filter-form' }, [input, el('div', { class: 'buttons' }, buttons)]);
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    var change = {};
                    change[key] = input.value.trim();
                    setFilter(change);
                });
                menu.appendChild(form);
            }

            // Today, Last 7 days and Last 30 days apply at once; a custom range applies with Show.
            function dateMenu(menu) { dateColumnMenu(menu, state, setFilter); }

            // The position a recruitment applicant applied for, and their résumé.
            function appliedForCell(item) {
                if (item.formType !== 'recruitment') return el('td', { 'data-label': 'Applied for', text: '—' });
                var resume = '/api/admin/enquiry-resume?id=' + encodeURIComponent(item.id) + '&view=1';
                return el('td', { 'data-label': 'Applied for' }, [
                    el('span', { class: 'designation', text: item.designation || '—' }),
                    item.hasResume ? el('a', { href: resume, target: '_blank', rel: 'noopener noreferrer', text: 'View PDF' }) : ''
                ]);
            }

            // ---- status and notes without leaving the list ----
            // Clicking the status opens an editor row under the enquiry. It loads the enquiry's current
            // status and notes, and saves through the same check as the enquiry page.
            var openEditor = null;

            function statusCell(item, row, columns) {
                var trigger = el('button', { type: 'button', class: 'status-trigger', 'aria-expanded': 'false', title: 'Change status or add a note' });
                function showBadge() {
                    clear(trigger).appendChild(badge(item.status, (STATUS_LABELS[item.status] || item.status) + ' ▾'));
                    trigger.setAttribute('aria-label', 'Status: ' + (STATUS_LABELS[item.status] || item.status) + '. Change status or add a note');
                }
                showBadge();
                trigger.addEventListener('click', function () {
                    var mine = openEditor && openEditor.trigger === trigger;
                    if (openEditor && !openEditor.close()) return;
                    if (!mine) statusEditor(item, row, columns, trigger, showBadge);
                });
                return el('td', { 'data-label': 'Status', class: 'status-cell' }, [trigger]);
            }

            function statusEditor(item, row, columns, trigger, showBadge) {
                var statuses = item.formType === 'recruitment' ? Object.keys(STATUS_LABELS) : GENERAL_STATUSES;
                var canDelete = item.formType !== 'recruitment';
                var current = null;
                var drafts = {};
                var select = el('select', { disabled: true }, statuses.map(function (key) {
                    return el('option', { value: key, text: STATUS_LABELS[key] });
                }).concat(canDelete ? [el('option', { value: DELETE, text: 'Delete' })] : []));
                var noteLabel = el('span', { text: 'Notes' });
                var note = el('textarea', { rows: 3, maxlength: 2000, placeholder: 'Optional internal note', disabled: true });
                var save = el('button', { type: 'submit', class: 'primary', text: 'Save', disabled: true });
                var cancel = el('button', { type: 'button', text: 'Cancel' });
                var message = el('p', { class: 'note', role: 'status', text: 'Loading…' });
                var binHint = el('p', { class: 'note bin-hint', hidden: true, text: BIN_HINT });
                var deleteHint = el('p', { class: 'note bin-hint delete-hint', hidden: true, text: DELETE_HINT });
                var noteField = el('label', {}, [noteLabel, note]);
                var panel = el('form', { class: 'status-editor', 'aria-label': 'Status and notes for ' + item.name }, [
                    el('label', {}, ['Status', select]),
                    binHint,
                    deleteHint,
                    noteField,
                    el('div', { class: 'buttons' }, [save, cancel]),
                    message
                ]);
                var editorRow = el('tr', { class: 'status-editor-row' }, [el('td', { colspan: columns }, [panel])]);
                row.after(editorRow);
                trigger.setAttribute('aria-expanded', 'true');
                openEditor = { trigger: trigger, close: close };

                function savedNote() {
                    return current.statusNotes[select.value] || '';
                }
                function dirty() {
                    return Boolean(current) && (select.value !== current.status || note.value.trim() !== savedNote());
                }
                function show() {
                    var deleting = select.value === DELETE;
                    noteField.hidden = deleting;
                    deleteHint.hidden = !deleting;
                    save.textContent = deleting ? 'Delete' : 'Save';
                    save.classList.toggle('primary', !deleting);
                    save.classList.toggle('danger-button', deleting);
                    binHint.hidden = select.value !== 'rejected';
                    if (deleting) { save.disabled = false; return; }
                    noteLabel.textContent = 'Notes for ' + STATUS_LABELS[select.value];
                    note.value = drafts[select.value] ?? savedNote();
                    save.disabled = !dirty();
                }
                function deleteEnquiry() {
                    if (!window.confirm('Delete the enquiry from ' + item.name + ' permanently? This cannot be undone.')) return;
                    select.disabled = save.disabled = cancel.disabled = true;
                    message.className = 'note';
                    message.textContent = 'Deleting…';
                    api('enquiry-delete', { method: 'POST', body: { id: item.id, expectedStatus: current.status } }).then(function (result) {
                        if (!result.ok) {
                            select.disabled = save.disabled = cancel.disabled = false;
                            message.className = 'error';
                            message.textContent = result.data.message || 'The enquiry could not be deleted.';
                            return;
                        }
                        close(true);
                        toast('Enquiry deleted');
                        reloadList();
                    });
                }
                // Returns false (and stays open) when there are unsaved changes the owner wants to keep.
                function close(force) {
                    if (!force && dirty() && !window.confirm('Discard the unsaved status change or note?')) return false;
                    editorRow.remove();
                    trigger.setAttribute('aria-expanded', 'false');
                    if (openEditor && openEditor.trigger === trigger) openEditor = null;
                    return true;
                }

                api('enquiry?id=' + encodeURIComponent(item.id)).then(function (result) {
                    if (!editorRow.isConnected) return;
                    if (!result.ok) {
                        message.className = 'error';
                        message.textContent = result.data.message || 'This enquiry could not be loaded.';
                        return;
                    }
                    current = { status: result.data.status, statusNotes: result.data.statusNotes || {} };
                    item.status = current.status;
                    showBadge();
                    select.value = current.status;
                    select.disabled = note.disabled = false;
                    message.textContent = '';
                    show();
                    select.focus();
                });

                select.addEventListener('change', function () { message.textContent = ''; show(); });
                note.addEventListener('input', function () {
                    drafts[select.value] = note.value;
                    save.disabled = !dirty();
                    message.textContent = '';
                });
                cancel.addEventListener('click', function () { if (close()) trigger.focus(); });
                panel.addEventListener('keydown', function (event) {
                    if (event.key === 'Escape' && close()) trigger.focus();
                });
                panel.addEventListener('submit', function (event) {
                    event.preventDefault();
                    if (save.disabled) return;
                    if (select.value === DELETE) { deleteEnquiry(); return; }
                    var statusChanged = select.value !== current.status;
                    select.disabled = note.disabled = save.disabled = cancel.disabled = true;
                    message.className = 'note';
                    message.textContent = 'Saving…';
                    api('enquiry-status', { method: 'POST', body: {
                        id: item.id, status: select.value, expectedStatus: current.status, note: drafts[select.value]
                    } }).then(function (result) {
                        select.disabled = note.disabled = cancel.disabled = false;
                        if (!result.ok) {
                            save.disabled = !dirty();
                            message.className = 'error';
                            message.textContent = result.data.message || 'The status could not be saved.';
                            return;
                        }
                        item.status = result.data.followUp.status;
                        if (result.data.followUp.bin) {
                            // Rejected: the application is now in the Recruitment Bin, so it leaves this list straight away.
                            close(true);
                            toast(BIN_MESSAGE, 6000);
                            reloadList();
                            return;
                        }
                        showBadge();
                        close(true);
                        trigger.focus();
                        toast(statusChanged ? 'Status changed to ' + STATUS_LABELS[item.status] : 'Note saved');
                    });
                });
            }
            load();
        });
    }

    // ---- Recruitment Bin ---------------------------------------------------------------------
    // Rejected applications wait here for 30 days. Staff can open one (notes and PDF included) and restore it; after
    // the 30 days it is deleted for good by the scheduled cleanup.

    function binPage() {
        start('bin', function (main) {
            clear(main);
            main.appendChild(el('h1', { text: 'Recruitment Bin' }));
            main.appendChild(el('p', { class: 'note', text: 'Applications you reject are kept here for 30 days so an accidental rejection can be undone. After that they are permanently deleted from the Agross database, including the PDF and any notes. Copies already emailed to the recruitment mailbox follow the mailbox’s own retention.' }));
            var message = el('p', { class: 'error', role: 'alert', hidden: true });
            var results = el('div', {});
            main.appendChild(message);
            main.appendChild(results);
            load();

            function load() {
                api('bin').then(function (result) {
                    if (!result.ok) {
                        showError(results, result.status === 403 ? 'You do not have access to the Recruitment Bin.' : (result.data.message || 'The Recruitment Bin could not be loaded.'), result.status === 403 ? null : load);
                        return;
                    }
                    render(result.data.items);
                });
            }

            function render(items) {
                clear(results);
                if (!items.length) {
                    results.appendChild(el('div', { class: 'card' }, [
                        el('p', { text: 'The Recruitment Bin is empty.' }),
                        el('p', { class: 'note', text: 'Applications you reject appear here for 30 days.' })
                    ]));
                    return;
                }
                var body = el('tbody');
                items.forEach(function (item) {
                    var restore = el('button', { type: 'button', text: 'Restore', 'aria-label': 'Restore ' + item.name });
                    restore.addEventListener('click', function () {
                        restore.disabled = true;
                        message.hidden = true;
                        api('enquiry-restore', { method: 'POST', body: { id: item.id } }).then(function (result) {
                            if (!result.ok) {
                                message.textContent = result.data.message || 'The application could not be restored.';
                                message.hidden = false;
                                load();
                                return;
                            }
                            toast('Application restored. It is back in Enquiries as ' + STATUS_LABELS[result.data.status] + '.', 5000);
                            load();
                        });
                    });
                    body.appendChild(el('tr', {}, [
                        el('td', { 'data-label': 'Applicant' }, [el('a', { href: '/admin/enquiries/' + item.id, text: item.name }), item.hasNote ? el('small', { text: 'Has a rejection note' }) : '']),
                        el('td', { 'data-label': 'Role', text: item.role }),
                        el('td', { 'data-label': 'Rejected', title: formatTime(item.rejectedAt) }, [shortDate(item.rejectedAt), el('small', { text: shortTime(item.rejectedAt) })]),
                        el('td', { 'data-label': 'Deleted after' }, [formatTime(item.deleteAfter), el('small', { text: daysLeft(item.deleteAfter) })]),
                        el('td', { 'data-label': 'Actions' }, [el('div', { class: 'buttons' }, [restore]), item.hasResume ? resumeActions(item.id) : ''])
                    ]));
                });
                results.appendChild(el('table', { 'aria-label': 'Applications in the Recruitment Bin' }, [
                    el('thead', {}, [el('tr', {}, ['Applicant', 'Role', 'Rejected', 'Deleted after', 'Actions'].map(function (heading) { return el('th', { scope: 'col', text: heading }); }))]),
                    body
                ]));
            }
        });
    }

    // ---- one enquiry -----------------------------------------------------------------

    function enquiryPage() {
        var id = window.location.pathname.split('/').pop();
        start('enquiry', function (main) {
            clear(main);
            var holder = el('div', {});
            var noteDrafts = {};
            var pendingNotice = '';      // shown once, after a rejection or a restore reloads the page
            var backLink = el('a', { class: 'back', href: '/admin/enquiries', text: '← Back to enquiries' });
            main.appendChild(backLink);
            main.appendChild(holder);
            load();

            function load() {
                api('enquiry?id=' + encodeURIComponent(id)).then(function (result) {
                    if (!result.ok) {
                        showError(holder, result.status === 404 ? 'This enquiry was not found.' : (result.data.message || 'The enquiry could not be loaded.'), result.status === 404 ? null : load);
                        return;
                    }
                    render(result.data);
                });
            }

            function followUpCard(enquiry) {
                var selected = enquiry.status;
                var statuses = enquiry.formType === 'recruitment' ? Object.keys(STATUS_LABELS) : GENERAL_STATUSES;
                var noteLabel = el('span', {});
                var note = el('textarea', { rows: 3, maxlength: 2000, placeholder: 'Optional internal note' });
                var save = el('button', { type: 'submit', class: 'primary', text: 'Save follow-up' });
                var message = el('p', { class: 'follow-up-message', role: 'status' });
                var changed = el('p', { class: 'note follow-up-message' });
                var buttons = statuses.map(function (key) {
                    var button = el('button', { type: 'button', text: STATUS_LABELS[key] });
                    button.addEventListener('click', function () {
                        selected = key;
                        showSelection();
                        message.textContent = '';
                    });
                    return button;
                });
                if (enquiry.formType !== 'recruitment') {
                    var deleteChoice = el('button', { type: 'button', text: 'Delete' });
                    deleteChoice.addEventListener('click', function () {
                        selected = DELETE;
                        showSelection();
                        message.textContent = '';
                    });
                    buttons.push(deleteChoice);
                    statuses = statuses.concat([DELETE]);
                }
                var binHint = el('p', { class: 'note bin-hint', hidden: true, text: BIN_HINT });
                var deleteHint = el('p', { class: 'note bin-hint delete-hint', hidden: true, text: DELETE_HINT });
                var noteField = el('label', {}, [noteLabel, note]);
                var form = el('form', { class: 'follow-up-form' }, [
                    el('div', { class: 'buttons' }, buttons),
                    binHint,
                    deleteHint,
                    noteField,
                    el('div', { class: 'buttons' }, [save]),
                    message, changed
                ]);

                function savedNote() {
                    return enquiry.statusNotes[selected] || '';
                }

                function showSelection() {
                    buttons.forEach(function (button, index) {
                        button.setAttribute('aria-pressed', String(statuses[index] === selected));
                    });
                    var deleting = selected === DELETE;
                    noteField.hidden = deleting;
                    deleteHint.hidden = !deleting;
                    save.textContent = deleting ? 'Delete enquiry' : 'Save follow-up';
                    save.classList.toggle('primary', !deleting);
                    save.classList.toggle('danger-button', deleting);
                    if (deleting) {
                        save.disabled = false;
                        binHint.hidden = true;
                        return;
                    }
                    noteLabel.textContent = 'Notes for ' + STATUS_LABELS[selected];
                    note.value = noteDrafts[selected] ?? savedNote();
                    save.disabled = selected === enquiry.status && note.value.trim() === savedNote();
                    binHint.hidden = selected !== 'rejected';
                    changed.textContent = enquiry.statusChangedAt
                        ? 'Last changed ' + formatTime(enquiry.statusChangedAt) + (enquiry.statusChangedBy ? ' by ' + enquiry.statusChangedBy : '') + '.'
                        : '';
                }

                note.addEventListener('input', function () {
                    noteDrafts[selected] = note.value;
                    save.disabled = selected === enquiry.status && note.value.trim() === savedNote();
                    message.textContent = '';
                });
                function deleteEnquiry() {
                    if (!window.confirm('Delete this enquiry permanently? This cannot be undone.')) return;
                    save.disabled = true;
                    buttons.forEach(function (button) { button.disabled = true; });
                    message.className = 'follow-up-message note';
                    message.textContent = 'Deleting…';
                    api('enquiry-delete', { method: 'POST', body: { id: enquiry.id, expectedStatus: enquiry.status } }).then(function (result) {
                        if (!result.ok) {
                            save.disabled = false;
                            buttons.forEach(function (button) { button.disabled = false; });
                            message.className = 'follow-up-message error';
                            message.textContent = result.data.message || 'The enquiry could not be deleted.';
                            return;
                        }
                        noteDrafts = {};
                        clear(holder).appendChild(el('div', { class: 'card' }, [
                            el('p', { role: 'status', text: 'The enquiry was deleted.' }),
                            el('a', { class: 'button', href: '/admin/enquiries', text: 'Back to Enquiries' })
                        ]));
                    });
                }
                form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    if (save.disabled) return;
                    if (selected === DELETE) { deleteEnquiry(); return; }
                    save.disabled = note.disabled = true;
                    buttons.forEach(function (button) { button.disabled = true; });
                    message.textContent = '';
                    api('enquiry-status', { method: 'POST', body: {
                        id: enquiry.id, status: selected, expectedStatus: enquiry.status, note: noteDrafts[selected]
                    } }).then(function (result) {
                        note.disabled = false;
                        buttons.forEach(function (button) { button.disabled = false; });
                        if (result.ok && result.data.followUp.bin) {
                            // Rejected: the page reloads as the application's Recruitment Bin view.
                            pendingNotice = BIN_MESSAGE;
                            noteDrafts = {};
                            load();
                            return;
                        }
                        if (result.ok) {
                            Object.assign(enquiry, result.data.followUp);
                            delete noteDrafts[selected];
                        }
                        showSelection();
                        message.className = 'follow-up-message ' + (result.ok ? 'note' : 'error');
                        message.textContent = result.ok ? 'Follow-up saved.' : (result.data.message || 'The follow-up could not be saved.');
                    });
                });
                showSelection();
                return el('div', { class: 'card' }, [el('h2', { text: 'Follow-up status' }), form]);
            }

            // What an application in the Recruitment Bin shows instead of the follow-up form: when it was rejected, when it will
            // be deleted, its notes (read only) and Restore.
            function binCard(enquiry) {
                var message = el('p', { class: 'error', role: 'alert', hidden: true });
                var restore = el('button', { type: 'button', class: 'primary', text: 'Restore' });
                restore.addEventListener('click', function () {
                    restore.disabled = true;
                    message.hidden = true;
                    api('enquiry-restore', { method: 'POST', body: { id: enquiry.id } }).then(function (result) {
                        if (!result.ok) {
                            restore.disabled = false;
                            message.textContent = result.data.message || 'The application could not be restored.';
                            message.hidden = false;
                            return;
                        }
                        pendingNotice = 'Application restored. It is back in the Enquiries list as ' + STATUS_LABELS[result.data.status] + '.';
                        load();
                    });
                });
                var notes = Object.keys(enquiry.statusNotes || {}).map(function (key) {
                    return el('div', {}, [el('strong', { text: 'Notes for ' + (STATUS_LABELS[key] || key) }), el('p', { class: 'note-text', text: enquiry.statusNotes[key] })]);
                });
                return el('div', { class: 'card bin-card' }, [
                    el('h2', { text: 'In the Recruitment Bin' }),
                    el('p', { text: 'Rejected ' + formatTime(enquiry.bin.rejectedAt) + '.' }),
                    el('p', {}, ['It will be permanently deleted after ' + formatTime(enquiry.bin.deleteAfter) + ' (' + daysLeft(enquiry.bin.deleteAfter) + '). Restore it before then to keep it.']),
                    notes.length ? el('div', { class: 'stack' }, notes) : el('p', { class: 'note', text: 'There are no notes.' }),
                    el('div', { class: 'buttons' }, [restore, el('a', { class: 'button', href: '/admin/bin', text: 'Open the Recruitment Bin' })]),
                    message
                ]);
            }

            function render(enquiry) {
                clear(holder);
                backLink.href = enquiry.bin ? '/admin/bin' : '/admin/enquiries';
                backLink.textContent = enquiry.bin ? '← Back to the Recruitment Bin' : '← Back to enquiries';
                if (pendingNotice) {
                    holder.appendChild(el('p', { class: 'notice-ok', role: 'status', text: pendingNotice }));
                    pendingNotice = '';
                }
                holder.appendChild(el('h1', { text: enquiry.formTitle + ' enquiry' }));

                var fields = el('dl', { class: 'fields' });
                fields.appendChild(el('dt', { text: 'Submitted' }));
                fields.appendChild(el('dd', { text: formatTime(enquiry.createdAt) }));
                enquiry.fields.forEach(function (field) {
                    fields.appendChild(el('dt', { text: field.label }));
                    fields.appendChild(el('dd', { text: field.value }));
                });
                if (enquiry.resumeFilename) {
                    fields.appendChild(el('dt', { text: 'Resume' }));
                    fields.appendChild(el('dd', {}, [
                        el('div', { text: enquiry.resumeFilename }),
                        resumeActions(enquiry.id)
                    ]));
                }
                if (enquiry.sourcePage) {
                    fields.appendChild(el('dt', { text: 'Sent from page' }));
                    fields.appendChild(el('dd', { text: enquiry.sourcePage }));
                }

                var statusCard = enquiry.bin ? binCard(enquiry) : followUpCard(enquiry);

                var note = enquiry.notification;
                var mailCard = el('div', { class: 'card' }, [
                    el('h2', { text: 'Email notification' }),
                    el('p', {}, [badge(note.state, EMAIL_LABELS[note.state] || note.state)])
                ]);
                mailCard.appendChild(el('p', { class: 'note', text: 'Sent to info@agromaxx.in with the visitor’s address as Reply-To. The enquiry is saved even when email fails.' }));
                if (note.errorCode) mailCard.appendChild(el('p', { class: 'error', text: ERROR_TEXT[note.errorCode] || ('Brevo problem: ' + note.errorCode) }));
                if (note.state === 'delivered') mailCard.appendChild(el('p', { class: 'note', text: 'Delivery confirmed by Brevo ' + formatTime(note.deliveredAt) + '.' }));
                else if (note.state === 'accepted') mailCard.appendChild(el('p', { class: 'note', text: 'Brevo accepted it ' + formatTime(note.acceptedAt) + '. Delivery has not been confirmed.' }));
                if (note.state === 'unconfirmed') mailCard.appendChild(el('p', { class: 'note', text: 'The result of the earlier attempt is not known. Retrying could send a duplicate email.' }));
                var retryMessage = el('p', { class: 'error', role: 'alert', hidden: true });
                if (note.state === 'failed' || note.state === 'unconfirmed' || (note.state === 'pending' && note.attempts === 0)) {
                    var retry = el('button', { type: 'button', class: 'primary', text: note.state === 'unconfirmed' ? 'Retry anyway' : 'Retry email' });
                    retry.addEventListener('click', function () {
                        if (note.state === 'unconfirmed' && !window.confirm('The earlier attempt may have been sent. Send again?')) return;
                        retry.disabled = true;
                        api('enquiry-retry', { method: 'POST', body: { id: enquiry.id, confirm: note.state === 'unconfirmed' } }).then(function (result) {
                            if (result.ok) {
                                load();
                            } else {
                                retryMessage.textContent = result.data.message || 'The email could not be retried.';
                                retryMessage.hidden = false;
                                retry.disabled = false;
                            }
                        });
                    });
                    mailCard.appendChild(retry);
                }
                mailCard.appendChild(retryMessage);
                if (note.history.length) {
                    mailCard.appendChild(el('ul', { class: 'history' }, note.history.map(function (entry) {
                        return el('li', { text: formatTime(entry.at) + ': ' + entry.event.replace(/_/g, ' ') + (entry.detail ? ' (' + entry.detail + ')' : '') });
                    })));
                }

                holder.appendChild(el('div', { class: 'detail' }, [
                    el('div', { class: 'card' }, [el('h2', { text: 'Submitted details' }), fields]),
                    el('div', { class: 'stack' }, [statusCard, mailCard])
                ]));
            }
        });
    }

    // ---- products ------------------------------------------------------------------------

    var PRODUCT_STATUS = { draft: 'Draft', published: 'Published', archived: 'Archived' };
    var CATALOGUE_LABELS = { chemical: 'Chemical', nonchemical: 'Non-chemical' };
    var LISTING_LABELS = { chemicals: 'Chemical grid', nonchemical: 'Non-chemical grid' };

    function productBadges(item) {
        var badges = [badge('product-' + item.status, PRODUCT_STATUS[item.status] || item.status)];
        if (item.hasChanges) badges.push(badge('pending', 'Unpublished changes'));
        if (item.needsDecision) badges.push(badge('failed', 'Decision needed'));
        return badges;
    }

    function listingText(listingPage, listingTab, tabs) {
        if (!listingPage) return 'Not listed';
        var tab = (tabs || []).filter(function (candidate) { return candidate.listing_page === listingPage && candidate.key === listingTab; })[0];
        return LISTING_LABELS[listingPage] + ' / ' + (tab ? tab.label : 'All only');
    }

    function productsPage() {
        start('products', function (main) {
            var params = new URLSearchParams(window.location.search);
            var page = Math.max(1, Number(params.get('page')) || 1);
            clear(main);
            var head = el('div', { class: 'page-head' }, [el('h1', { text: 'Products' })]);
            if (can('products_edit')) head.appendChild(el('a', { class: 'button primary', href: '/admin/products/new', text: 'Add product' }));
            main.appendChild(head);
            var liveBox = el('div', {});
            main.appendChild(liveBox);

            var state = {};
            var keys = ['catalogue', 'status', 'category', 'listing', 'tab', 'q', 'from', 'to'];
            keys.forEach(function (key) { state[key] = params.get(key) || ''; });
            var latestLoad = 0;
            var filters = columnFilters();
            var facetData = null;
            var results = el('div', {});
            var filterBox = el('div', { class: 'range-note', role: 'status' });
            main.appendChild(filterBox);
            main.appendChild(results);

            var statusOptions = [
                ['draft', 'Draft (never published)'], ['published', 'Published'], ['archived', 'Archived'],
                ['changes', 'Published, with unpublished changes'], ['decision', 'Decision needed (from the import)']
            ];

            function setFilter(change) {
                filters.close();
                Object.assign(state, change);
                page = 1;
                load();
            }

            function formQuery() {
                var query = new URLSearchParams();
                keys.forEach(function (key) { if (state[key]) query.set(key, state[key]); });
                return query;
            }

            function showFilters() {
                clear(filterBox);
                keys.forEach(function (key) {
                    if (!state[key]) return;
                    var label = key === 'q' ? 'Product' : key.charAt(0).toUpperCase() + key.slice(1);
                    var chip = el('button', { type: 'button', class: 'filter-chip', text: label + ': ' + state[key] + ' ×', 'aria-label': 'Remove ' + label + ' filter' });
                    chip.addEventListener('click', function () {
                        var change = {}; change[key] = '';
                        setFilter(change);
                    });
                    filterBox.appendChild(chip);
                });
                if (formQuery().toString()) filterBox.appendChild(el('a', { class: 'clear-filters', href: '/admin/products', text: 'Clear all filters' }));
                filterBox.hidden = !filterBox.firstChild;
            }

            function listMenu(menu, key, options) {
                [['', 'All']].concat(options).forEach(function (option) {
                    var button = el('button', { type: 'button', class: 'column-filter-option', 'aria-pressed': String(state[key] === option[0]), text: option[1] });
                    button.addEventListener('click', function () {
                        var change = {}; change[key] = option[0];
                        if (key === 'listing') change.tab = '';
                        setFilter(change);
                    });
                    menu.appendChild(button);
                });
            }

            function productMenu(menu) {
                var input = el('input', { type: 'search', value: state.q, placeholder: 'Name or ID', maxlength: 100, 'aria-label': 'Search by product name or ID' });
                var clearSearch = el('button', { type: 'button', text: 'Clear' });
                clearSearch.addEventListener('click', function () { setFilter({ q: '' }); });
                var form = el('form', { class: 'column-filter-form' }, [input, el('div', { class: 'buttons' }, [
                    el('button', { type: 'submit', class: 'primary', text: 'Search' }), clearSearch
                ])]);
                form.addEventListener('submit', function (event) { event.preventDefault(); setFilter({ q: input.value.trim() }); });
                menu.appendChild(form);
            }

            function listingMenu(menu) {
                listMenu(menu, 'listing', Object.keys(LISTING_LABELS).map(function (key) { return [key, LISTING_LABELS[key]]; }).concat([['none', 'Not listed']]));
                var tabs = facetData.tabs.filter(function (tab) { return !state.listing || tab.listing_page === state.listing; });
                var select = el('select', { 'aria-label': 'Listing tab' }, [el('option', { value: '', text: 'All tabs' })].concat(tabs.map(function (tab, index) {
                    return el('option', { value: String(index), text: LISTING_LABELS[tab.listing_page] + ': ' + tab.label });
                })));
                var selected = tabs.findIndex(function (tab) { return tab.key === state.tab && (!state.listing || tab.listing_page === state.listing); });
                select.value = selected < 0 ? '' : String(selected);
                select.addEventListener('change', function () {
                    var tab = tabs[Number(select.value)];
                    setFilter(select.value === '' ? { tab: '' } : { listing: tab.listing_page, tab: tab.key });
                });
                if (state.listing !== 'none') menu.appendChild(el('div', { class: 'column-filter-form' }, [el('label', {}, ['Tab', select])]));
            }

            function headings() {
                var categories = Array.from(new Set(facetData.categories.map(function (row) { return row.category; }))).sort();
                var chosenStatus = statusOptions.find(function (option) { return option[0] === state.status; });
                var listingLabel = state.listing === 'none' ? 'Not listed' : LISTING_LABELS[state.listing] || '';
                if (state.tab) {
                    var tab = facetData.tabs.find(function (tab) { return tab.key === state.tab && (!state.listing || tab.listing_page === state.listing); });
                    listingLabel = tab ? listingText(tab.listing_page, tab.key, facetData.tabs) : state.tab;
                }
                return [
                    filters.heading('Product', state.q, Boolean(state.q), productMenu),
                    filters.heading('Catalogue', CATALOGUE_LABELS[state.catalogue] || state.catalogue, Boolean(state.catalogue), function (menu) {
                        listMenu(menu, 'catalogue', [['chemical', 'Chemical'], ['nonchemical', 'Non-chemical']]);
                    }),
                    filters.heading('Category', state.category, Boolean(state.category), function (menu) { listMenu(menu, 'category', categories.map(function (name) { return [name, name]; })); }),
                    filters.heading('Listing', listingLabel, Boolean(state.listing || state.tab), listingMenu),
                    filters.heading('Status', chosenStatus ? chosenStatus[1] : state.status, Boolean(state.status), function (menu) { listMenu(menu, 'status', statusOptions); }),
                    filters.heading('Updated', [state.from, state.to].filter(Boolean).join(' – '), Boolean(state.from || state.to), function (menu) { dateColumnMenu(menu, state, setFilter); })
                ];
            }

            function renderLive() {
                clear(liveBox);
                var counts = facetData.counts;
                var text = facetData.live
                    ? 'The public site is using the managed catalogue.'
                    : 'The public site is still using its original pages. Visitors see no change until the managed catalogue is switched on.';
                var card = el('div', { class: 'card live-card' }, [
                    el('div', {}, [
                        el('strong', { text: facetData.live ? 'Managed catalogue is ON' : 'Managed catalogue is OFF' }),
                        el('p', { class: 'note', text: text }),
                        el('p', { class: 'note', text: counts.published + ' published, ' + counts.draft + ' draft, ' + counts.archived + ' archived, ' + counts.changes + ' with unpublished changes, ' + counts.decision + ' awaiting a decision.' })
                    ])
                ]);
                if (facetData.canPublish) {
                    var toggle = el('button', { type: 'button', text: facetData.live ? 'Switch back to the original pages' : 'Switch on the managed catalogue' });
                    toggle.addEventListener('click', function () {
                        var message = facetData.live
                            ? 'Switch the public site back to its original pages? Published products stay saved.'
                            : 'Switch the public site to the managed catalogue? Grids, product pages and search will show only published products.';
                        if (!window.confirm(message)) return;
                        api('catalogue-live', { method: 'POST', body: { live: !facetData.live } }).then(function (result) {
                            if (result.ok) loadFacets(); else window.alert(result.data.message || 'The change could not be made.');
                        });
                    });
                    card.appendChild(toggle);
                }
                liveBox.appendChild(card);
            }

            function loadFacets() {
                return api('product-facets').then(function (result) {
                    if (!result.ok) { showError(results, result.data.message || 'The product list could not be loaded.', loadFacets); return; }
                    facetData = result.data;
                    renderLive();
                    load();
                });
            }

            function load() {
                filters.close();
                var loadId = ++latestLoad;
                showFilters();
                var query = formQuery();
                var shown = new URLSearchParams(query);
                if (page > 1) shown.set('page', String(page));
                window.history.replaceState(null, '', '/admin/products' + (shown.toString() ? '?' + shown.toString() : ''));
                query.set('page', String(page));
                clear(results).appendChild(el('p', { class: 'note', text: 'Loading…' }));
                api('products?' + query.toString()).then(function (result) {
                    if (loadId !== latestLoad) return;
                    if (!result.ok) { showError(results, result.data.message || 'The products could not be loaded.', load); return; }
                    render(result.data);
                });
            }

            function render(data) {
                clear(results);
                var body = el('tbody');
                data.items.forEach(function (item) {
                    body.appendChild(el('tr', {}, [
                        el('td', {}, [el('a', { href: '/admin/products/' + item.id, text: item.name || '(no name)' }), el('small', { text: item.productId })]),
                        el('td', { 'data-label': 'Catalogue', text: CATALOGUE_LABELS[item.catalogue] }),
                        el('td', { 'data-label': 'Category', text: item.category }),
                        el('td', { 'data-label': 'Listing', text: listingText(item.listingPage, item.listingTab, facetData.tabs) }),
                        el('td', { 'data-label': 'Status' }, [el('div', { class: 'badges' }, productBadges(item))]),
                        el('td', { 'data-label': 'Updated', text: formatTime(item.updatedAt) })
                    ]));
                });
                if (!data.items.length) body.appendChild(el('tr', {}, [el('td', { colspan: 6, class: 'empty-cell' }, [
                    el('p', { class: 'note', text: 'No products match these filters.' }),
                    el('a', { class: 'button', href: '/admin/products', text: 'Clear all filters' })
                ])]));
                results.appendChild(el('table', { class: 'inbox-table products-table' }, [
                    el('thead', {}, [el('tr', {}, headings().map(function (heading) { return el('th', { scope: 'col', class: 'filter-heading' }, [heading]); }))]),
                    body
                ]));
                if (!data.items.length) return;
                var first = (data.page - 1) * data.pageSize + 1;
                var last = first + data.items.length - 1;
                var prev = el('button', { type: 'button', text: 'Previous', disabled: data.page <= 1 });
                var next = el('button', { type: 'button', text: 'Next', disabled: last >= data.total });
                prev.addEventListener('click', function () { page = data.page - 1; load(); });
                next.addEventListener('click', function () { page = data.page + 1; load(); });
                results.appendChild(el('div', { class: 'pager' }, [el('span', { class: 'note', text: 'Showing ' + first + '–' + last + ' of ' + data.total }), el('div', { class: 'buttons' }, [prev, next])]));
            }

            loadFacets();
        });
    }

    var TEXT_INPUTS = [
        ['target_crops', 'Target crops'], ['target_pests', 'Target pests'], ['target_diseases', 'Target diseases'],
        ['target_insects', 'Target insects'], ['target_weeds', 'Target weeds'], ['application', 'Application'], ['dose', 'Dose'], ['packing', 'Packing sizes']
    ];

    function productEditPage() {
        var idFromPath = window.location.pathname.split('/').pop();
        var isNew = idFromPath === 'new';
        start('product-edit', function (main) {
            clear(main);
            var holder = el('div', {});
            main.appendChild(el('a', { class: 'back', href: '/admin/products', text: '← Back to products' }));
            main.appendChild(holder);
            var tabs = [];
            var gridInfo = { grid: null, current: null, requested: null, counts: {}, live: false };   // positions for a new product
            var product = null;       // the record from the server (null while adding)
            var imageState = { image: null, image_id: null };
            var dirty = false;
            var fields = {};
            var messages = el('div', { class: 'messages', role: 'status' });
            var validation = { errors: {}, warnings: [] };

            window.addEventListener('beforeunload', function (event) {
                if (dirty) { event.preventDefault(); event.returnValue = ''; }
            });

            api('product-facets').then(function (facets) {
                if (!facets.ok) { showError(holder, facets.data.message || 'The page could not be loaded.'); return; }
                tabs = facets.data.tabs;
                gridInfo = { grid: null, current: null, requested: null, counts: facets.data.gridCounts || {}, live: facets.data.live };
                if (isNew) { build(null); return; }
                reload();
            });

            function reload() {
                api('product?id=' + encodeURIComponent(idFromPath)).then(function (result) {
                    if (!result.ok) { showError(holder, result.status === 404 ? 'This product was not found.' : (result.data.message || 'The product could not be loaded.'), result.status === 404 ? null : reload); return; }
                    product = result.data;
                    validation = product.validation || validation;
                    build(product);
                });
            }

            function say(text, isError) {
                clear(messages);
                if (text) messages.appendChild(el('p', { class: isError ? 'error' : 'ok', role: isError ? 'alert' : 'status', text: text }));
            }

            function input(name, label, props) {
                var node = el(props && props.tag || 'input', Object.assign({ name: name, id: 'f-' + name }, props && props.attrs || {}));
                fields[name] = node;
                node.addEventListener('input', function () { dirty = true; syncPagePreview(); });
                if (node.tagName === 'SELECT') node.addEventListener('change', syncPagePreview);
                var wrap = el('label', { class: props && props.wide ? 'wide' : '' }, [label, node, el('span', { class: 'field-error', 'data-error-for': name, hidden: true })]);
                return wrap;
            }

            function setValue(name, value) {
                if (fields[name]) fields[name].value = value === null || value === undefined ? '' : value;
            }

            function fill(content) {
                content = content || {};
                ['name', 'category', 'subcategory', 'type', 'description', 'technical', 'benefits', 'tags', 'image_alt']
                    .concat(TEXT_INPUTS.map(function (pair) { return pair[0]; })).forEach(function (name) { setValue(name, content[name]); });
                setValue('aliases', (content.aliases || []).join('\n'));
                fields.listing_page.value = content.listing_page || '';
                refreshTabs(content.listing_tab || '');
                imageState = { image: content.image || null, image_id: content.image_id || null };
                drawImage();
                showValidation();
            }

            function refreshTabs(selected) {
                var page = fields.listing_page.value;
                clear(fields.listing_tab);
                fields.listing_tab.appendChild(el('option', { value: '', text: page ? 'All only' : 'Not applicable' }));
                tabs.filter(function (tab) { return tab.listing_page === page; }).forEach(function (tab) {
                    fields.listing_tab.appendChild(el('option', { value: tab.key, text: tab.label }));
                });
                fields.listing_tab.value = selected || '';
                fields.listing_tab.disabled = !page;
            }

            // ---- position in the grid -------------------------------------------------------------
            // The field holds the place asked for in "All" of the chosen grid (the same order is used, filtered,
            // in every category tab). It shows the live place and any requested move saved in the draft.
            var positionInfo = gridInfo;
            var positionHint = el('span', { class: 'note position-hint', id: 'position-hint' });

            function positionField() {
                var wrap = input('position', 'Position in All products', {
                    attrs: { type: 'number', min: '1', step: '1', inputmode: 'numeric', 'aria-describedby': 'position-hint' }
                });
                wrap.appendChild(positionHint);
                fields.position.addEventListener('input', showPosition);
                return wrap;
            }

            function fillPosition(info) {
                positionInfo = info || gridInfo;
                var shown = positionInfo.requested || positionInfo.current;
                fields.position.value = shown ? String(shown) : '';
                showPosition();
            }

            // The positions this product may ask for in the chosen grid: 1..N if it is live there, 1..N+1 if it would join.
            function positionRange(page) {
                var count = positionInfo.counts[page] || 0;
                return positionInfo.grid === page ? count : count + 1;
            }

            function showPosition() {
                var page = fields.listing_page.value;
                var field = fields.position;
                var error = document.querySelector('[data-error-for="position"]');
                var lines = [];
                field.disabled = !page;
                if (!page) {
                    field.value = '';
                    lines.push('Not listed in a grid, so it has no position.');
                } else {
                    var max = positionRange(page);
                    var title = LISTING_LABELS[page];
                    field.max = String(max);
                    lines.push(max === 1 ? 'Only position 1 is available in the ' + title + '.' : 'From 1 to ' + max + ' in the ' + title + '.');
                    if (positionInfo.grid === page) lines.push('Live now at #' + positionInfo.current + '.');
                    else if (positionInfo.grid) lines.push('Live now at #' + positionInfo.current + ' in the ' + LISTING_LABELS[positionInfo.grid] + '. Publishing moves it to the ' + title + '.');
                    if (positionInfo.grid !== page) lines.push('Leave blank to add it at the end (#' + max + ').');
                    if (positionInfo.requested && positionInfo.requested !== positionInfo.current) {
                        lines.push('Requested in the draft: #' + positionInfo.requested + '. It is applied when you publish.');
                    }
                    if (!positionInfo.live) lines.push('The public site is showing the original pages, so positions take effect once the managed catalogue is switched on.');
                    var value = field.value.trim();
                    var bad = value !== '' && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max);
                    if (error) {
                        error.textContent = bad ? 'Enter a whole number from 1 to ' + max + '.' : '';
                        error.hidden = !bad;
                    }
                }
                positionHint.textContent = lines.join(' ');
            }

            // Shows what publishing changes in the grid, asks to confirm, then publishes with the confirmed
            // positions. If another admin changed the order meanwhile, the server refuses and the new moves are shown.
            function publishWithPositions() {
                api('product-publish-preview?id=' + encodeURIComponent(product.id)).then(function (result) {
                    if (!result.ok) { say(result.data.message || 'The positions could not be checked.', true); return; }
                    if (result.data.error) {
                        validation = { errors: Object.assign({}, validation.errors, { position: result.data.error }), warnings: validation.warnings };
                        showValidation();
                        say(result.data.error, true);
                        return;
                    }
                    confirmPublish(result.data, 'Publish this version to the public catalogue?');
                });
            }

            function confirmPublish(plan, question) {
                var lines = plan.lines || [];
                if (!window.confirm(question + (lines.length ? '\n\n' + lines.join('\n') : ''))) return;
                api('product-publish', { method: 'POST', body: { id: product.id, positionToken: plan.token } }).then(function (result) {
                    if (!result.ok) {
                        if (result.status === 409 && result.data.code === 'positions_changed') {
                            confirmPublish(result.data.positions, 'The order of the grid changed after the positions were shown. Review the updated positions, then publish?');
                            return;
                        }
                        if (result.data.errors) { validation = { errors: result.data.errors, warnings: validation.warnings }; showValidation(); }
                        say(result.data.message || 'That could not be done.', true);
                        return;
                    }
                    var done = (result.data.positions && result.data.positions.lines) || [];
                    dirty = false;
                    reload();
                    window.setTimeout(function () { say(['Published. Visitors see this version.'].concat(done).join(' ')); }, 400);
                });
            }

            function collect() {
                var content = {
                    listing_page: fields.listing_page.value || null, listing_tab: fields.listing_tab.value || null,
                    aliases: fields.aliases.value.split('\n'), image: imageState.image, image_id: imageState.image_id
                };
                ['name', 'category', 'subcategory', 'type', 'description', 'technical', 'benefits', 'tags', 'image_alt']
                    .concat(TEXT_INPUTS.map(function (pair) { return pair[0]; })).forEach(function (name) { content[name] = fields[name].value; });
                return content;
            }

            function showValidation() {
                document.querySelectorAll('[data-error-for]').forEach(function (node) {
                    var message = validation.errors && validation.errors[node.getAttribute('data-error-for')];
                    node.textContent = message || '';
                    node.hidden = !message;
                });
                var box = document.getElementById('validation-box');
                if (!box) return;
                clear(box);
                var errors = Object.keys(validation.errors || {});
                if (errors.length) {
                    box.appendChild(el('p', { class: 'error', text: 'Before this can be published:' }));
                    box.appendChild(el('ul', {}, errors.map(function (name) { return el('li', { text: validation.errors[name] }); })));
                }
                if ((validation.warnings || []).length) {
                    box.appendChild(el('p', { class: 'note', text: 'Things to check (these do not block publishing):' }));
                    box.appendChild(el('ul', {}, validation.warnings.map(function (text) { return el('li', { text: text }); })));
                }
            }

            function imageSrc() {
                if (imageState.image_id) return '/api/admin/product-image?id=' + imageState.image_id;
                return imageState.image ? '/' + imageState.image : null;
            }

            var imageBox = el('div', { class: 'image-box' });
            function drawImage() {
                clear(imageBox);
                var src = imageSrc();
                imageBox.appendChild(src ? el('img', { class: 'product-thumb', src: src, alt: '' }) : el('p', { class: 'note', text: 'No image yet. The Agross logo is shown instead.' }));
                var file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', id: 'image-file' });
                var status = el('p', { class: 'note' });
                file.addEventListener('change', function () {
                    var chosen = file.files && file.files[0];
                    if (!chosen) return;
                    if (chosen.size > 2 * 1024 * 1024) { status.textContent = 'That image is larger than 2 MB.'; status.className = 'error'; return; }
                    var reader = new FileReader();
                    status.textContent = 'Uploading…';
                    reader.onload = function () {
                        var data = String(reader.result).split(',')[1] || '';
                        api('product-image-upload', { method: 'POST', body: { filename: chosen.name, dataBase64: data } }).then(function (result) {
                            if (!result.ok) { status.textContent = result.data.message || 'The image could not be uploaded.'; status.className = 'error'; return; }
                            imageState = { image: null, image_id: result.data.id };
                            if (!fields.image_alt.value) fields.image_alt.value = fields.name.value;
                            dirty = true;
                            drawImage();
                            syncPagePreview();
                        });
                    };
                    reader.readAsDataURL(chosen);
                });
                imageBox.appendChild(el('label', { class: 'file-label' }, [src ? 'Replace image (PNG, JPEG or WebP, up to 2 MB)' : 'Upload image (PNG, JPEG or WebP, up to 2 MB)', file]));
                if (src) {
                    var remove = el('button', { type: 'button', text: 'Remove image' });
                    remove.addEventListener('click', function () { imageState = { image: null, image_id: null }; dirty = true; drawImage(); syncPagePreview(); });
                    imageBox.appendChild(remove);
                }
                imageBox.appendChild(status);
            }

            function save(thenDo) {
                var content = collect();
                var position = fields.position.disabled ? null : fields.position.value.trim();
                var request = isNew && !product
                    ? api('product-create', { method: 'POST', body: { catalogue: fields.catalogue.value, productId: fields.productId.value.trim(), content: content, position: position } })
                    : api('product-save', { method: 'POST', body: { id: product.id, version: product.version, content: content, position: position } });
                return request.then(function (result) {
                    if (!result.ok) {
                        if (result.data.errors) { validation = { errors: result.data.errors, warnings: validation.warnings }; showValidation(); }
                        say(result.data.message || 'The draft could not be saved.', true);
                        return null;
                    }
                    dirty = false;
                    if (isNew && !product) {
                        window.location.assign('/admin/products/' + result.data.id);
                        return null;
                    }
                    return api('product?id=' + encodeURIComponent(product.id)).then(function (fresh) {
                        if (fresh.ok) {
                            product = fresh.data;
                            validation = product.validation;
                            positionInfo = product.positions;
                            showPosition();
                        }
                        say('Draft saved.');
                        clear(historyBox);
                        clear(deleteBox);
                        buildHistory(product);
                        refreshStatus();
                        showValidation();
                        refreshPreviews();
                        if (thenDo) thenDo();
                        return product;
                    });
                });
            }

            function act(route, body, doneMessage, confirmText) {
                if (confirmText && !window.confirm(confirmText)) return;
                api(route, { method: 'POST', body: body }).then(function (result) {
                    if (!result.ok) {
                        if (result.data.errors) { validation = { errors: result.data.errors, warnings: validation.warnings }; showValidation(); }
                        say(result.data.message || 'That could not be done.', true);
                        return;
                    }
                    dirty = false;
                    reload();
                    window.setTimeout(function () { say(doneMessage); }, 400);
                });
            }

            var DETAIL_PAGES = { chemical: 'product.html', nonchemical: 'nonchemical-details.html' };
            var PREVIEW_WIDTH = 1000;           // the page is drawn this wide, then scaled down to fit the column
            var managementOpen = false;

            var titleBadges = el('span', { class: 'badges title-badges' });
            var decisionBox = el('div', { class: 'decision', hidden: true });
            var managementBox = el('details', { class: 'card management' });
            var statusBox = el('div', { class: 'management-part' });
            var historyBox = el('div', { class: 'management-part' });
            var deleteBox = el('div', { class: 'management-part danger-part' });
            var actionsBox = el('div', { class: 'buttons sticky' });
            managementBox.addEventListener('toggle', function () { managementOpen = managementBox.open; });

            function refreshStatus() {
                clear(statusBox);
                clear(titleBadges);
                clear(decisionBox);
                decisionBox.hidden = true;
                if (!product) {
                    statusBox.appendChild(el('p', { class: 'note', text: 'New products are saved as drafts. Nothing is public until you publish.' }));
                    actions();
                    return;
                }
                productBadges({ status: product.status, hasChanges: product.hasChanges, needsDecision: product.needsDecision }).forEach(function (node) { titleBadges.appendChild(node); });
                statusBox.appendChild(el('h3', { text: 'Status' }));
                statusBox.appendChild(el('p', {}, productBadges({ status: product.status, hasChanges: product.hasChanges, needsDecision: product.needsDecision })));
                var lines = [];
                if (product.publishedAt) lines.push('Published ' + formatTime(product.publishedAt) + (product.publishedBy ? ' by ' + product.publishedBy : '') + '.');
                lines.push('Last edited ' + formatTime(product.updatedAt) + (product.updatedBy ? ' by ' + product.updatedBy : '') + '.');
                if (product.status === 'published' && product.hasChanges) lines.push('Visitors still see the published version. Your edits are a draft.');
                if (product.status === 'draft') lines.push('Never published. Visitors cannot see this product.');
                if (product.status === 'archived') lines.push('Archived: hidden from grids and search. Visitors who follow an old link see a "no longer available" message.');
                lines.forEach(function (text) { statusBox.appendChild(el('p', { class: 'note', text: text })); });
                if (product.needsDecision) {
                    // Import notes are guidance for the person editing, so they stay above the form.
                    decisionBox.hidden = false;
                    decisionBox.appendChild(el('strong', { text: 'Decision needed' }));
                    (product.importNotes || []).forEach(function (text) { decisionBox.appendChild(el('p', { class: 'note', text: text })); });
                    if (product.importAlternate) {
                        var load = el('button', { type: 'button', text: 'Load the second record into the form' });
                        load.addEventListener('click', function () {
                            if (!window.confirm('Replace the form with the second record from the source data? Nothing is saved until you press Save draft.')) return;
                            fill(product.importAlternate); dirty = true;
                        });
                        decisionBox.appendChild(load);
                    }
                    if (product.canPublish) {
                        var done = el('button', { type: 'button', text: 'Mark decision as made' });
                        done.addEventListener('click', function () { act('product-decision-clear', { id: product.id }, 'Marked as decided.'); });
                        decisionBox.appendChild(done);
                    }
                }
                actions();
            }

            function actions() {
                clear(actionsBox);
                var saveButton = el('button', { type: 'button', class: 'primary', text: 'Save draft' });
                saveButton.addEventListener('click', function () { save(); });
                actionsBox.appendChild(saveButton);
                if (!product) return;
                var preview = el('button', { type: 'button', text: 'Preview' });
                preview.addEventListener('click', function () { pagePreview.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
                actionsBox.appendChild(preview);
                if (product.canPublish && product.status !== 'archived') {
                    var publish = el('button', { type: 'button', class: 'primary', text: product.status === 'published' ? 'Publish changes' : 'Publish', disabled: product.status === 'published' && !product.hasChanges && !dirty });
                    publish.addEventListener('click', function () {
                        if (dirty) save(publishWithPositions); else publishWithPositions();
                    });
                    actionsBox.appendChild(publish);
                }
                if (product.status === 'published' && product.hasChanges) {
                    var discard = el('button', { type: 'button', text: 'Discard draft changes' });
                    discard.addEventListener('click', function () { act('product-discard', { id: product.id }, 'Draft changes discarded.', 'Throw away your unpublished changes and go back to the published version?'); });
                    actionsBox.appendChild(discard);
                }
                if (product.canPublish) {
                    if (product.status === 'archived') {
                        var restore = el('button', { type: 'button', text: 'Restore' });
                        restore.addEventListener('click', function () { act('product-restore', { id: product.id }, 'Restored.'); });
                        actionsBox.appendChild(restore);
                    } else {
                        var archive = el('button', { type: 'button', text: 'Archive' });
                        archive.addEventListener('click', function () { act('product-archive', { id: product.id }, 'Archived. It is hidden from the grid and search.', 'Archive this product? It disappears from the grid and search.'); });
                        actionsBox.appendChild(archive);
                    }
                }
            }

            // ---- previews (right-hand column) ----------------------------------------------------------

            // The page preview is the real public detail page, opened in "embed" mode (no site header or footer)
            // and starting with the saved draft. It is drawn at desktop width and scaled to fit the column; on a narrow
            // screen it is shown at its natural width instead, which is the phone layout.
            var pageFrame = el('iframe', { class: 'page-preview-frame', title: 'Product page preview' });
            var pageWrap = el('div', { class: 'page-preview-wrap' }, [pageFrame]);
            var pageNote = el('p', { class: 'note' });
            var pageLink = el('a', { class: 'button', target: '_blank', rel: 'noopener', text: 'Open full-size saved draft', hidden: true });
            var pagePreview = el('div', { class: 'card preview-card' }, [
                el('h2', { text: 'Product page preview' }), pageNote, el('div', { class: 'page-preview-scroll' }, [pageWrap]), pageLink
            ]);
            var cardFrame = el('iframe', { class: 'card-preview', sandbox: 'allow-same-origin', title: 'Product card preview' });
            var cardPreview = el('div', { class: 'card preview-card' }, [el('h2', { text: 'Grid card preview' }), cardFrame]);

            function syncPagePreview() {
                var doc = pageFrame.contentDocument;
                if (!product || !doc || doc.documentElement.dataset.productPreview !== product.id) return;

                var content = collect();
                var fieldsToShow = ['name', 'category', 'description', 'technical', 'benefits']
                    .concat(TEXT_INPUTS.map(function (pair) { return pair[0]; }));
                fieldsToShow.forEach(function (name) {
                    var key = name.replace('_', '');
                    var field = doc.getElementById('product-' + key);
                    var heading = doc.getElementById(key + '-heading');
                    var value = content[name].trim();
                    if (name === 'technical' || (name === 'benefits' && product.catalogue === 'nonchemical')) {
                        // Allow the same simple formatting as the saved draft. Escape every other fragment.
                        field.innerHTML = value.split(/(<br\s*\/?>|<\/?(?:b|strong|i|em|u|sub|sup)\s*>)/gi)
                            .map(function (part, index) {
                                return index % 2 ? part : part.replace(/&(?!(?:amp|lt|gt|quot|#39|#\d+);)/g, '&amp;')
                                    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
                            }).join('');
                    } else {
                        field.textContent = value;
                    }
                    if (heading) heading.style.display = field.style.display = value ? 'block' : 'none';
                });

                var image = doc.getElementById('product-image');
                var src = new URL(imageSrc() || '/assets/agross-logo.png', doc.baseURI).href;
                if (image.dataset.previewSrc !== src) {
                    image.dataset.previewSrc = src;
                    if (image.src !== src) image.src = src;
                }
                image.alt = content.image_alt.trim() || content.name.trim();
                sizePagePreview();
            }

            window.addEventListener('message', function (event) {
                if (event.origin === window.location.origin && event.source === pageFrame.contentWindow &&
                    event.data === 'agross-product-preview-ready') syncPagePreview();
            });

            function sizePagePreview() {
                var wide = window.matchMedia('(min-width: 900px)').matches;
                var available = pageWrap.parentNode.clientWidth;
                var scale = wide ? Math.min(1, available / PREVIEW_WIDTH) : 1;
                var width = wide ? PREVIEW_WIDTH : available;
                var height = 400;
                try { height = Math.max(400, pageFrame.contentDocument.documentElement.scrollHeight); } catch (error) { /* still loading */ }
                pageFrame.style.width = width + 'px';
                pageFrame.style.height = height + 'px';
                pageFrame.style.transform = scale === 1 ? '' : 'scale(' + scale + ')';
                pageWrap.style.width = (width * scale) + 'px';
                pageWrap.style.height = (height * scale) + 'px';
            }

            var sizeTimer = null;
            function watchPageSize() {
                // The page fills itself in after it loads (product data, then the fitted photo), so check a few times.
                var tries = 0;
                window.clearInterval(sizeTimer);
                sizeTimer = window.setInterval(function () {
                    sizePagePreview();
                    if (++tries > 24) window.clearInterval(sizeTimer);
                }, 250);
            }

            function loadPagePreview() {
                if (!product) {
                    pageNote.textContent = 'Save the draft to see how the product page will look.';
                    pageLink.hidden = true;
                    pageWrap.hidden = true;
                    return;
                }
                var address = DETAIL_PAGES[product.catalogue] + '?productId=' + encodeURIComponent(product.productId) + '&preview=' + product.id;
                pageNote.textContent = 'Updates as you edit. Select Save draft to keep your changes.';
                pageLink.href = '/' + address;
                pageLink.hidden = false;
                pageWrap.hidden = false;
                pageFrame.onload = function () { sizePagePreview(); syncPagePreview(); watchPageSize(); };
                pageFrame.src = '/' + address + '&embed=1&t=' + Date.now();
            }

            function loadCardPreview() {
                if (!product) { cardPreview.hidden = true; return; }
                api('product-preview?id=' + encodeURIComponent(product.id)).then(function (result) {
                    if (!result.ok) return;
                    cardPreview.hidden = false;
                    cardFrame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/assets/dist/output.css"><link rel="stylesheet" href="/admin-assets/card-preview.css"></head><body><div class="container"><div class="grid mt-30 gap-30 grid-cols-1">' + result.data.cardHtml + '</div></div></body></html>';
                });
            }

            function refreshPreviews() {
                loadPagePreview();
                loadCardPreview();
            }

            window.addEventListener('resize', function () { sizePagePreview(); });

            // ---- the page ------------------------------------------------------------------------------------

            function build(record) {
                clear(holder);
                var heading = record ? (record.content.name || record.productId) : 'Add product';
                holder.appendChild(el('div', { class: 'page-head title-row' }, [el('h1', { text: heading }), titleBadges]));
                holder.appendChild(decisionBox);
                var identity = el('div', { class: 'grid-form' }, [
                    input('productId', 'Product ID (used in the web address; cannot change later)', { attrs: { maxlength: '80', autocomplete: 'off', placeholder: 'for example: maxx eleven' } }),
                    (function () {
                        var wrap = input('catalogue', 'Catalogue (cannot change later)', { tag: 'select' });
                        fields.catalogue.appendChild(el('option', { value: 'chemical', text: 'Chemical' }));
                        fields.catalogue.appendChild(el('option', { value: 'nonchemical', text: 'Non-chemical' }));
                        return wrap;
                    }()),
                    input('name', 'Name', { attrs: { maxlength: '120' } })
                ]);
                var listing = el('div', { class: 'grid-form' }, [
                    input('category', 'Category', { attrs: { list: 'category-list', maxlength: '120' } }),
                    input('subcategory', 'Subcategory', { attrs: { maxlength: '200' } }),
                    input('type', 'Type', { attrs: { maxlength: '40' } }),
                    (function () {
                        var wrap = input('listing_page', 'Listing', { tag: 'select' });
                        fields.listing_page.appendChild(el('option', { value: '', text: 'Not listed in a grid' }));
                        fields.listing_page.appendChild(el('option', { value: 'chemicals', text: 'Chemical grid' }));
                        fields.listing_page.appendChild(el('option', { value: 'nonchemical', text: 'Non-chemical grid' }));
                        fields.listing_page.addEventListener('change', function () { refreshTabs(''); showPosition(); });
                        return wrap;
                    }()),
                    input('listing_tab', 'Listing tab', { tag: 'select' }),
                    positionField()
                ]);
                var details = el('div', { class: 'grid-form' }, [
                    input('description', 'Description', { tag: 'textarea', wide: true, attrs: { rows: '3' } }),
                    input('technical', 'Technical or composition details (line breaks and simple bold/italic only)', { tag: 'textarea', wide: true, attrs: { rows: '3' } })
                ].concat(TEXT_INPUTS.map(function (pair) { return input(pair[0], pair[1], { attrs: { maxlength: '1000' } }); })).concat([
                    input('benefits', 'Benefits', { tag: 'textarea', wide: true, attrs: { rows: '3' } }),
                    input('aliases', 'Search aliases (one per line; other spellings people may type)', { tag: 'textarea', wide: true, attrs: { rows: '3' } }),
                    input('tags', 'Tags', { attrs: { maxlength: '600' }, wide: true })
                ]));
                var imageCard = el('div', { class: 'card' }, [el('h2', { text: 'Image' }), imageBox, input('image_alt', 'Image description (for people who cannot see it)', { attrs: { maxlength: '200' } })]);
                var datalist = el('datalist', { id: 'category-list' });
                holder.appendChild(datalist);
                api('product-facets').then(function (result) {
                    if (result.ok) result.data.categories.forEach(function (row) { datalist.appendChild(el('option', { value: row.category })); });
                });

                var formColumn = el('div', { class: 'stack editor-form' }, [
                    el('div', { class: 'card' }, [el('h2', { text: 'Identity' }), identity]),
                    el('div', { class: 'card' }, [el('h2', { text: 'Listing' }), listing]),
                    el('div', { class: 'card' }, [el('h2', { text: 'Details' }), details]),
                    imageCard
                ]);
                var previewColumn = el('div', { class: 'stack editor-preview' }, [pagePreview, cardPreview]);
                holder.appendChild(el('div', { class: 'editor-layout' }, [formColumn, previewColumn]));
                holder.appendChild(el('div', { class: 'card', id: 'validation-box' }));
                holder.appendChild(messages);
                holder.appendChild(actionsBox);

                // Status, history and deleting are kept out of the way, below the editor.
                clear(managementBox);
                managementBox.appendChild(el('summary', { text: 'Product management' }));
                managementBox.appendChild(el('div', { class: 'management-body' }, [statusBox, historyBox, deleteBox]));
                managementBox.open = managementOpen;
                holder.appendChild(managementBox);

                if (record) {
                    fields.productId.value = record.productId;
                    fields.productId.readOnly = true;
                    fields.catalogue.value = record.catalogue;
                    fields.catalogue.disabled = true;
                }
                fill(record ? record.content : {});
                fillPosition(record ? record.positions : gridInfo);
                dirty = false;
                clear(historyBox);
                clear(deleteBox);
                if (record) { buildHistory(record); }
                refreshStatus();
                refreshPreviews();
            }

            function buildHistory(record) {
                historyBox.appendChild(el('h3', { text: 'History' }));
                if (!record.revisions.length) historyBox.appendChild(el('p', { class: 'note', text: 'No history yet.' }));
                var list = el('ul', { class: 'history' });
                record.revisions.forEach(function (revision) {
                    var item = el('li', { text: '#' + revision.number + ' ' + revision.action.replace(/_/g, ' ') + ', ' + formatTime(revision.at) + (revision.actor ? ' by ' + revision.actor : '') + ' ' });
                    var restore = el('button', { type: 'button', class: 'link', text: 'load into draft' });
                    restore.addEventListener('click', function () {
                        act('product-revision-restore', { id: record.id, number: revision.number }, 'That version is now your draft. Publish it when you are ready.', 'Load version #' + revision.number + ' into the draft? It replaces the current draft.');
                    });
                    item.appendChild(restore);
                    list.appendChild(item);
                });
                historyBox.appendChild(list);

                var canDelete = record.canPublish && (record.status === 'archived' || (record.status === 'draft' && !record.published));
                if (canDelete) {
                    deleteBox.appendChild(el('h3', { text: 'Delete permanently' }));
                    deleteBox.appendChild(el('p', { class: 'note', text: 'This cannot be undone. Normally you should archive instead. Type the product ID to confirm.' }));
                    var confirmInput = el('input', { type: 'text', placeholder: record.productId, autocomplete: 'off' });
                    var del = el('button', { type: 'button', text: 'Delete permanently' });
                    del.addEventListener('click', function () {
                        api('product-delete', { method: 'POST', body: { id: record.id, confirmProductId: confirmInput.value } }).then(function (result) {
                            if (result.ok) window.location.assign('/admin/products'); else say(result.data.message || 'It could not be deleted.', true);
                        });
                    });
                    deleteBox.appendChild(confirmInput);
                    deleteBox.appendChild(del);
                }
            }
        });
    }

    // ---- formatted text for job openings -------------------------------------------------------------
    // A small editor for bold and italic text. The formatting shows as it is applied. The text is read back as
    // paragraphs of runs ({ t, b, i }) from how each piece of text looks (its computed weight and style), so the result
    // does not depend on which markup a browser produced. Pasted and dropped content is only ever inserted as plain text.
    // A heading is one line and is bold unless a part of it is switched to regular.

    var BLOCK_TAGS = { DIV: 1, P: 1, LI: 1, UL: 1, OL: 1, H1: 1, H2: 1, H3: 1, H4: 1, BLOCKQUOTE: 1, PRE: 1 };
    var richFieldCount = 0;

    function isBoldText(node) {
        var weight = window.getComputedStyle(node.nodeType === 1 ? node : node.parentNode).fontWeight;
        return weight === 'bold' || parseInt(weight, 10) >= 600;
    }

    function isItalicText(node) {
        var style = window.getComputedStyle(node.nodeType === 1 ? node : node.parentNode).fontStyle;
        return style === 'italic' || style === 'oblique';
    }

    function richEditor(config) {
        var multiline = Boolean(config.multiline);
        var editable = el('div', {
            class: 'rt-editor' + (multiline ? '' : ' rt-heading'), contenteditable: 'true', role: 'textbox', spellcheck: 'true',
            'aria-multiline': String(multiline), 'aria-label': config.label, 'data-placeholder': config.placeholder || '', 'data-empty': 'true'
        });
        var bold = el('button', { type: 'button', class: 'rt-button', 'aria-pressed': 'false', 'aria-label': 'Bold', title: 'Bold (Ctrl+B)' }, [el('strong', { text: 'B' })]);
        var italic = el('button', { type: 'button', class: 'rt-button', 'aria-pressed': 'false', 'aria-label': 'Italic', title: 'Italic (Ctrl+I)' }, [el('em', { text: 'I' })]);
        var toolbar = el('div', { class: 'rt-toolbar', role: 'toolbar', 'aria-label': config.label + ': formatting' }, [bold, italic]);
        var error = el('span', { class: 'field-error', role: 'alert', hidden: true });
        var node = el('div', { class: 'rt' }, [toolbar, editable, error]);
        var saved = null; // the last selection inside this editor, kept for when focus moves to a button

        function syncEmpty() {
            editable.setAttribute('data-empty', String(editable.textContent.replace(/\u200b/g, '') === ''));
        }

        // A description always sits in paragraph blocks, so a new paragraph looks different from a line break.
        function ensureBlock() {
            if (!multiline || editable.firstElementChild) return;
            clear(editable);
            editable.appendChild(el('div', {}, [el('br')]));
        }

        // Text pieces inside a range, with the part of each that is selected.
        function segmentsOf(range) {
            var out = [];
            var walker = document.createTreeWalker(editable, NodeFilter.SHOW_TEXT);
            var text;
            while ((text = walker.nextNode())) {
                if (!range.intersectsNode(text)) continue;
                var start = text === range.startContainer ? range.startOffset : 0;
                var end = text === range.endContainer ? range.endOffset : text.length;
                if (end > start) out.push({ node: text, start: start, end: end });
            }
            return out;
        }

        function stateOf(flag) {
            if (!saved) return false;
            var test = flag === 'b' ? isBoldText : isItalicText;
            if (saved.collapsed) return test(saved.startContainer);
            var segments = segmentsOf(saved);
            return segments.length > 0 && segments.every(function (segment) { return test(segment.node); });
        }

        function showState() {
            bold.setAttribute('aria-pressed', String(stateOf('b')));
            italic.setAttribute('aria-pressed', String(stateOf('i')));
        }

        function remember() {
            var selection = window.getSelection();
            if (!selection.rangeCount) return;
            var range = selection.getRangeAt(0);
            if (!editable.contains(range.startContainer) || !editable.contains(range.endContainer)) return;
            saved = range.cloneRange();
            showState();
        }
        document.addEventListener('selectionchange', remember);
        // Some browsers are slow to report a selection made with the mouse or keys, so look again when they finish.
        editable.addEventListener('mouseup', remember);
        editable.addEventListener('keyup', remember);

        // Makes one piece of text bold (or regular) or italic (or not). A small marked span carries the change; a span
        // that already wraps just this text is reused, so repeated toggling does not pile up markup.
        function setFlag(text, flag, on) {
            if ((flag === 'b' ? isBoldText(text) : isItalicText(text)) === on) return;
            var onClass = flag === 'b' ? 'rt-b' : 'rt-i';
            var offClass = flag === 'b' ? 'rt-nb' : 'rt-ni';
            var parent = text.parentNode;
            var mark = parent !== editable && parent.classList.contains('rt-mark') && parent.childNodes.length === 1 ? parent : null;
            if (!mark) {
                mark = el('span', { class: 'rt-mark' });
                parent.insertBefore(mark, text);
                mark.appendChild(text);
            }
            mark.classList.remove(onClass, offClass);
            mark.classList.add(on ? onClass : offClass);
        }

        function toggleRange(range, flag) {
            var segments = segmentsOf(range);
            if (!segments.length) return range;
            var test = flag === 'b' ? isBoldText : isItalicText;
            var turnOn = !segments.every(function (segment) { return test(segment.node); });
            var pieces = [];
            for (var k = segments.length - 1; k >= 0; k--) { // last piece first, so earlier offsets stay valid
                var piece = segments[k].node;
                if (segments[k].end < piece.length) piece.splitText(segments[k].end);
                if (segments[k].start > 0) piece = piece.splitText(segments[k].start);
                pieces.unshift(piece);
            }
            pieces.forEach(function (piece) { setFlag(piece, flag, turnOn); });
            var next = document.createRange();
            next.setStartBefore(pieces[0]);
            next.setEndAfter(pieces[pieces.length - 1]);
            return next;
        }

        // With nothing selected, the next characters typed take the new setting: an invisible marker holds the caret.
        function toggleAtCaret(range, flag) {
            var test = flag === 'b' ? isBoldText : isItalicText;
            var here = range.startContainer;
            var holder;
            if (here.nodeType === 3 && here.nodeValue === '\u200b' && here.parentNode.classList.contains('rt-mark')) {
                holder = here;
            } else {
                holder = document.createTextNode('\u200b');
                var mark = el('span', { class: 'rt-mark' }, [holder]);
                if (here.nodeType === 3) here.parentNode.insertBefore(mark, here.splitText(range.startOffset));
                else here.insertBefore(mark, here.childNodes[range.startOffset] || null);
            }
            setFlag(holder, flag, !test(holder));
            var caret = document.createRange();
            caret.setStart(holder, holder.length);
            caret.collapse(true);
            return caret;
        }

        function toggle(flag) {
            remember(); // the selection as it is now; the remembered one is only for when focus has moved to a button
            if (!saved || editable.getAttribute('contenteditable') !== 'true') return;
            editable.focus({ preventScroll: true });
            var selection = window.getSelection();
            selection.removeAllRanges();
            selection.addRange(saved);
            var range = selection.getRangeAt(0);
            var next = range.collapsed ? toggleAtCaret(range, flag) : toggleRange(range, flag);
            selection.removeAllRanges();
            selection.addRange(next);
            saved = next.cloneRange();
            showState();
            syncEmpty();
            if (config.onChange) config.onChange();
        }

        function insertPlain(text) {
            text = text.replace(/\r\n?/g, '\n');
            if (!multiline) text = text.replace(/\s*\n\s*/g, ' ');
            if (!text) return;
            if (!document.execCommand('insertText', false, text)) {
                var selection = window.getSelection();
                if (!selection.rangeCount) return;
                var range = selection.getRangeAt(0);
                var piece = document.createTextNode(text);
                range.deleteContents();
                range.insertNode(piece);
                range.setStartAfter(piece);
                range.collapse(true);
                selection.removeAllRanges();
                selection.addRange(range);
            }
            syncEmpty();
            if (config.onChange) config.onChange();
        }

        editable.addEventListener('keydown', function (event) {
            var modifier = (event.ctrlKey || event.metaKey) && !event.altKey;
            var key = event.key && event.key.toLowerCase();
            if (modifier && (key === 'b' || key === 'i')) {
                event.preventDefault();
                remember();
                toggle(key);
            } else if (event.key === 'Enter' && !multiline) {
                event.preventDefault();
            }
        });
        // The formatting menus of phones and some browsers arrive here instead of as key presses.
        editable.addEventListener('beforeinput', function (event) {
            if (event.inputType === 'formatBold' || event.inputType === 'formatItalic') {
                event.preventDefault();
                remember();
                toggle(event.inputType === 'formatBold' ? 'b' : 'i');
            } else if (/^format/.test(event.inputType) || (!multiline && /^insert(Paragraph|LineBreak)$/.test(event.inputType))) {
                event.preventDefault();
            }
        });
        editable.addEventListener('paste', function (event) {
            event.preventDefault();
            insertPlain(((event.clipboardData || window.clipboardData).getData('text/plain')) || '');
        });
        editable.addEventListener('dragover', function (event) { event.preventDefault(); });
        editable.addEventListener('drop', function (event) { event.preventDefault(); });
        editable.addEventListener('input', function () {
            ensureBlock();
            syncEmpty();
            if (config.onChange) config.onChange();
        });
        [bold, italic].forEach(function (button) {
            // Pressing the button must not take the selection away from the text.
            button.addEventListener('mousedown', function (event) { event.preventDefault(); });
        });
        // Leaving the field clears the highlight; the selection is still remembered for the buttons.
        node.addEventListener('focusout', function (event) {
            if (event.relatedTarget && node.contains(event.relatedTarget)) return;
            bold.setAttribute('aria-pressed', 'false');
            italic.setAttribute('aria-pressed', 'false');
        });
        bold.addEventListener('click', function () { toggle('b'); });
        italic.addEventListener('click', function () { toggle('i'); });

        function appendRuns(parent, runs) {
            runs.forEach(function (run) {
                var wantBold = multiline ? run.b === true : run.b !== false;
                var classes = [];
                if (wantBold !== !multiline) classes.push(wantBold ? 'rt-b' : 'rt-nb');
                if (run.i) classes.push('rt-i');
                run.t.split('\n').forEach(function (line, index) {
                    if (index) parent.appendChild(el('br'));
                    if (!line) return;
                    var text = document.createTextNode(line);
                    parent.appendChild(classes.length ? el('span', { class: 'rt-mark ' + classes.join(' ') }, [text]) : text);
                });
            });
        }

        function write(value) {
            clear(editable);
            saved = null;
            if (!multiline) {
                appendRuns(editable, value || []);
            } else {
                (value || []).forEach(function (paragraph) {
                    var block = el('div');
                    appendRuns(block, paragraph);
                    editable.appendChild(block);
                });
            }
            ensureBlock();
            showState();
            syncEmpty();
        }

        // Paragraphs of runs (a heading: one list of runs) from what is on screen.
        function read() {
            var paragraphs = [];
            var current = null;
            function runs() {
                if (!current) { current = []; paragraphs.push(current); }
                return current;
            }
            function add(list, text, b, i) {
                var last = list[list.length - 1];
                if (last && last.b === b && last.i === i) last.t += text;
                else list.push({ t: text, b: b, i: i });
            }
            function walk(parent) {
                Array.prototype.forEach.call(parent.childNodes, function (child) {
                    if (child.nodeType === 3) {
                        var text = child.nodeValue.replace(/\u200b/g, '').replace(/\u00a0/g, ' ').replace(/\r?\n/g, ' ');
                        if (text) add(runs(), text, isBoldText(child), isItalicText(child));
                    } else if (child.nodeType === 1) {
                        if (child.nodeName === 'BR') {
                            var list = runs();
                            var last = list[list.length - 1];
                            add(list, '\n', last ? last.b : false, last ? last.i : false);
                        } else if (BLOCK_TAGS[child.nodeName]) {
                            current = null;
                            walk(child);
                            current = null;
                        } else {
                            walk(child);
                        }
                    }
                });
            }
            walk(editable);
            var cleaned = paragraphs.map(function (paragraph) {
                // A line break at either end only holds an empty line open in the browser.
                while (paragraph.length && !paragraph[paragraph.length - 1].t.replace(/\n+$/, '')) paragraph.pop();
                if (paragraph.length) paragraph[paragraph.length - 1].t = paragraph[paragraph.length - 1].t.replace(/\n+$/, '');
                while (paragraph.length && !paragraph[0].t.replace(/^\n+/, '')) paragraph.shift();
                if (paragraph.length) paragraph[0].t = paragraph[0].t.replace(/^\n+/, '');
                return paragraph;
            }).filter(function (paragraph) {
                return paragraph.some(function (run) { return run.t.trim(); });
            });
            function plain(run) {
                var out = { t: run.t };
                if (multiline) { if (run.b) out.b = true; } else { out.b = run.b; }
                if (run.i) out.i = true;
                return out;
            }
            if (!multiline) {
                return [].concat.apply([], cleaned).map(function (run) { return plain({ t: run.t.replace(/\n/g, ' '), b: run.b, i: run.i }); });
            }
            return cleaned.map(function (paragraph) { return paragraph.map(plain); });
        }

        ensureBlock();
        return {
            node: node,
            editable: editable,
            read: read,
            write: write,
            focus: function () { editable.focus(); },
            isEmpty: function () { return read().length === 0; },
            setError: function (message) {
                error.textContent = message || '';
                error.hidden = !message;
                if (message) editable.setAttribute('aria-invalid', 'true');
                else editable.removeAttribute('aria-invalid');
            },
            setDisabled: function (disabled) {
                editable.setAttribute('contenteditable', disabled ? 'false' : 'true');
                bold.disabled = italic.disabled = disabled;
            },
            destroy: function () { document.removeEventListener('selectionchange', remember); }
        };
    }

    // A label above an editor, linked so a screen reader announces it with the field.
    function richField(text, editor) {
        var id = 'rt-label-' + (++richFieldCount);
        editor.editable.removeAttribute('aria-label');
        editor.editable.setAttribute('aria-labelledby', id);
        return el('div', { class: 'rt-field' }, [el('span', { class: 'rt-label', id: id, text: text }), editor.node]);
    }

    function recruitingPage() {
        start('recruiting', function (main) {
            clear(main).appendChild(el('div', { class: 'page-head' }, [
                el('h1', { text: 'Recruiting' }),
                el('a', { class: 'button', href: '/joinus.html', target: '_blank', rel: 'noopener', text: 'View Join Us page' })
            ]));
            main.appendChild(el('p', { class: 'note', text: 'Open positions appear on the Join Us page. Close a position when you stop accepting applications.' }));
            var content = el('div', { class: 'detail recruiting-layout' });
            main.appendChild(content);
            load();

            async function load() {
                clear(content).appendChild(el('p', { class: 'note', text: 'Loading openings…' }));
                var result = await api('recruiting');
                if (!result.ok) return showError(content, result.data.message || 'Could not load openings.', load);
                render(result.data.openings);
            }

            function render(openings) {
                var activeId;
                var saving = false;
                var sections = []; // { node, title, heading, body, remove }
                var listing = el('div', { class: 'stack' });
                var formTitle = el('h2', { text: 'Create opening' });
                var designation = el('input', { type: 'text', required: true, maxlength: 120 });
                var area = el('input', { name: 'area', type: 'text', maxlength: 120, placeholder: 'e.g. Bhopal, Madhya Pradesh' });
                var description = richEditor({ label: 'Description', multiline: true, placeholder: 'Introduce the role' });
                var sectionList = el('div', { class: 'opening-sections' });
                var addSection = el('button', { type: 'button', class: 'add-section', text: '+ Add section' });
                var visibility = el('select', {}, [
                    el('option', { value: 'closed', text: 'Closed — hidden from Join Us' }),
                    el('option', { value: 'open', text: 'Open — accepting applications' })
                ]);
                var submit = el('button', { class: 'primary', type: 'submit', text: 'Create opening' });
                var cancel = el('button', { type: 'button', text: 'Cancel edit', hidden: true });
                var message = el('p', { class: 'note recruiting-message', role: 'status' });
                var newOpening = el('button', { type: 'button', text: 'New opening' });
                var form = el('form', { class: 'form' }, [
                    el('label', {}, ['Designation', designation]),
                    el('label', {}, ['Area (optional)', area]),
                    richField('Description', description),
                    sectionList,
                    addSection,
                    el('label', {}, ['Status', visibility]),
                    el('div', { class: 'buttons' }, [submit, cancel]),
                    message
                ]);
                clear(content).append(
                    el('section', { class: 'card' }, [
                        el('div', { class: 'recruiting-list-head' }, [el('h2', { text: 'Job openings' }), newOpening]),
                        listing
                    ]),
                    el('section', { class: 'card' }, [formTitle, form])
                );
                draw();

                function renumber() {
                    sections.forEach(function (section, index) {
                        section.title.textContent = 'Section ' + (index + 1);
                        section.remove.setAttribute('aria-label', 'Remove section ' + (index + 1));
                    });
                }

                // Appends one section, with the heading and description of a saved one or empty fields.
                function addSectionRow(data) {
                    var heading = richEditor({ label: 'Section heading', multiline: false, placeholder: 'e.g. Key Responsibilities' });
                    var body = richEditor({ label: 'Section description', multiline: true, placeholder: 'Describe this section' });
                    var title = el('h3', { class: 'opening-section-title' });
                    var remove = el('button', { type: 'button', class: 'remove-section', text: 'Remove section' });
                    var node = el('div', { class: 'opening-section', role: 'group' }, [
                        el('div', { class: 'opening-section-head' }, [title, remove]),
                        richField('Section heading', heading),
                        richField('Section description', body)
                    ]);
                    var section = { node: node, title: title, heading: heading, body: body, remove: remove };
                    heading.write(data && data.heading);
                    body.write(data && data.body);
                    remove.addEventListener('click', function () {
                        if (saving) return;
                        var filled = !heading.isEmpty() || !body.isEmpty();
                        if (filled && !window.confirm('Remove this section and its text?')) return;
                        heading.destroy();
                        body.destroy();
                        node.remove();
                        sections.splice(sections.indexOf(section), 1);
                        renumber();
                        addSection.focus();
                    });
                    sections.push(section);
                    sectionList.appendChild(node);
                    renumber();
                    return section;
                }

                function clearErrors() {
                    description.setError('');
                    sections.forEach(function (section) { section.heading.setError(''); section.body.setError(''); });
                }

                function setForm(opening) {
                    activeId = opening && opening.id;
                    designation.value = opening ? opening.designation : '';
                    area.value = opening && opening.area || '';
                    description.write(opening ? opening.intro : []);
                    sections.forEach(function (section) { section.heading.destroy(); section.body.destroy(); });
                    sections.length = 0;
                    clear(sectionList);
                    ((opening && opening.sections) || []).forEach(addSectionRow);
                    clearErrors();
                    visibility.value = opening && opening.isOpen ? 'open' : 'closed';
                    formTitle.textContent = opening ? 'Edit opening' : 'Create opening';
                    submit.textContent = opening ? 'Save changes' : 'Create opening';
                    cancel.hidden = !opening;
                }

                function draw() {
                    clear(listing);
                    if (!openings.length) {
                        listing.appendChild(el('p', { class: 'note', text: 'No openings yet. Create your first position to get started.' }));
                        return;
                    }
                    openings.forEach(function (opening) {
                        var edit = el('button', { type: 'button', text: 'Edit', 'aria-label': 'Edit ' + opening.designation });
                        edit.addEventListener('click', function () {
                            if (saving) return;
                            setForm(opening);
                            message.textContent = '';
                            designation.focus();
                        });
                        listing.appendChild(el('div', { class: 'recruiting-row' }, [
                            el('div', {}, [
                                el('strong', { text: opening.designation }),
                                el('small', { class: 'note', text: (opening.area ? opening.area + ' · ' : '') + 'Updated ' + formatTime(opening.updatedAt) })
                            ]),
                            badge(opening.isOpen ? 'accepted' : '', opening.isOpen ? 'Open' : 'Closed'),
                            edit
                        ]));
                    });
                }

                function startNew() {
                    if (saving) return;
                    setForm();
                    message.textContent = '';
                    designation.focus();
                }
                cancel.addEventListener('click', startNew);
                newOpening.addEventListener('click', startNew);
                addSection.addEventListener('click', function () {
                    if (saving) return;
                    addSectionRow().heading.focus();
                });

                function setSaving(on) {
                    saving = on;
                    [designation, area, visibility, submit, cancel, addSection].forEach(function (control) { control.disabled = on; });
                    description.setDisabled(on);
                    sections.forEach(function (section) { section.heading.setDisabled(on); section.body.setDisabled(on); section.remove.disabled = on; });
                }

                form.addEventListener('submit', async function (event) {
                    event.preventDefault();
                    if (saving) return;
                    var body = {
                        id: activeId, designation: designation.value, area: area.value, intro: description.read(), isOpen: visibility.value === 'open',
                        // Every section is sent, empty ones too, so a problem is reported against the right section.
                        sections: sections.map(function (section) { return { heading: section.heading.read(), body: section.body.read() }; })
                    };
                    clearErrors();
                    setSaving(true);
                    message.className = 'note recruiting-message';
                    message.textContent = 'Saving…';
                    var result = await api('recruiting', { method: 'POST', body: body });
                    setSaving(false);
                    if (!result.ok) {
                        message.className = 'error recruiting-message';
                        message.textContent = result.data.message || 'Could not save the opening.';
                        // Everything typed stays in the form. Problems are shown next to the field they belong to.
                        var errors = result.data.errors || {};
                        var first = null;
                        if (errors.intro) { description.setError(errors.intro); first = description; }
                        Object.keys(errors.sections || {}).forEach(function (index) {
                            var section = sections[Number(index)];
                            if (!section) return;
                            var problem = errors.sections[index];
                            if (problem.heading) { section.heading.setError(problem.heading); first = first || section.heading; }
                            if (problem.body) { section.body.setError(problem.body); first = first || section.body; }
                        });
                        if (first) first.focus();
                        return;
                    }
                    var saved = result.data.opening;
                    var index = openings.findIndex(function (opening) { return opening.id === saved.id; });
                    if (index < 0) openings.unshift(saved);
                    else openings[index] = saved;
                    openings.sort(function (a, b) { return Number(b.isOpen) - Number(a.isOpen); });
                    draw();
                    setForm(saved);
                    message.textContent = saved.isOpen ? 'Saved. This opening is visible on Join Us.' : 'Saved. This opening is hidden from Join Us.';
                });
            }
        });
    }

    var page = document.body.getAttribute('data-page');
    if (page === 'products') productsPage();
    else if (page === 'recruiting') recruitingPage();
    else if (page === 'product-edit') productEditPage();
    else if (page === 'login') loginPage();
    else if (page === 'password') passwordPage();
    else if (page === 'overview') overviewPage();
    else if (page === 'analytics') analyticsPage();
    else if (page === 'inbox') inboxPage();
    else if (page === 'bin') binPage();
    else if (page === 'enquiry') enquiryPage();
}());
