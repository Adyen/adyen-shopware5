;(function ($) {
    'use strict';

    $.plugin('adyen-express-checkout', {
        /**
         * Plugin default options.
         */
        defaults: {
            checkoutConfigUrl: '',
            additionalDataUrl: '',
            paypalUpdateOrder: '',
            checkoutShippingPaymentUrl: '/checkout/shippingPayment/sTarget/checkout',
            adyenPaymentMethodType: '',
            stateDataInputSelector: 'input[name=adyenExpressPaymentMethodStateData]',
            shippingAddressInputSelector: 'input[name=adyenShippingAddress]',
            billingAddressInputSelector: 'input[name=adyenBillingAddress]',
            shippingAddress: [],
            billingAddress: [],
            emailInputSelector: 'input[name=adyenEmail]',
            confirmFormSelector: 'form[data-adyen-express-checkout-form]',
            userLoggedIn: $('input[name=adyenLoggedIn]').length
        },

        checkoutController: null,

        init: function () {
            let me = this;

            me.applyDataAttributes();

            me.checkoutController = new AdyenComponents.CheckoutController({
                "checkoutConfigUrl": me.opts.checkoutConfigUrl,
                "showPayButton": true,
                "requireAddress": !me.opts.userLoggedIn,
                "requireEmail": !me.opts.userLoggedIn,
                "sessionStorage": StorageManager.getStorage('session'),
                "onStateChange": $.proxy(me.submitOrder, me),
                "onAdditionalDetails": $.proxy(me.onAdditionalDetails, me),
                "onAuthorized": $.proxy(me.onAuthorized, me),
                "onPaymentDataChanged": $.proxy(me.onPaymentDataChanged, me),
                "onApplePayPaymentAuthorized": $.proxy(me.onApplePayPaymentAuthorized, me),
                "onShippingContactSelected": $.proxy(me.onShippingContactSelected, me),
                "onShopperDetails": $.proxy(me.onShopperDetails, me),
                "onShippingAddressChanged": $.proxy(me.onShippingAddressChanged, me),
            });

            me.mountExpressCheckoutButtons();
        },

        mountExpressCheckoutButtons: function () {
            let me = this;

            me.checkoutController.mount(me.opts.adyenPaymentMethodType, me.$el[0]);
        },

        /**
         * @param isSubmit True when triggered by the web component submit (pay button click), false for any other
         *                 component state change.
         */
        submitOrder: function (isSubmit) {
            let me = this;

            if (!me.checkoutController.getPaymentMethodStateData()) {
                me.checkoutController.forceFetchingComponentStateData();

                return;
            }

            if (me.opts.adyenPaymentMethodType === 'applepay' && !me.opts.userLoggedIn) {
                return;
            }

            // Google Pay guest: the form is posted from onAuthorized, once the shopper email and address are known.
            // The component submit, which follows onAuthorized, posts it only if onAuthorized could not.
            if (me.isGooglePay() && !me.opts.userLoggedIn) {
                if (isSubmit !== true || me.guestFormSubmitted) {
                    return;
                }

                me.guestFormSubmitted = true;
            }

            // PayPal starts the transaction only on the button click (submit). The PayPal component also updates its
            // state (and triggers onChange) while the shopper approves the payment; that must not start a new one.
            if (me.opts.adyenPaymentMethodType === 'paypal' && isSubmit !== true) {
                return;
            }

            let expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector);

            // Make sure that wallet payment state data is submitted
            expressCheckoutForm.find(me.opts.stateDataInputSelector).val(me.checkoutController.getPaymentMethodStateData());
            if (me.opts.adyenPaymentMethodType !== 'paypal') {
                expressCheckoutForm.submit();

                return;
            }

            var url = expressCheckoutForm.attr('action');
            $.ajax({
                type: "POST",
                url: url + '/isXHR/1',
                data: expressCheckoutForm.serialize(),
                success: function (data) {
                    if (data.nextStepUrl) {
                        window.location.href = data.nextStepUrl;
                        return;
                    }

                    if (!data.action) {
                        window.location.href = me.opts.checkoutShippingPaymentUrl;
                        return;
                    }

                    me.signature = data.signature;
                    me.reference = data.reference;

                    if (data.pspReference) {
                        me.pspReference = data.pspReference;
                    }

                    me.paymentData = null;
                    if (data.action.paymentData) {
                        me.paymentData = data.action.paymentData
                    }

                    me.checkoutController.handleAction(data.action);
                },
                error: function (data) {
                    window.location.href = me.opts.checkoutShippingPaymentUrl;
                }
            });
        },

        isGooglePay: function () {
            return this.opts.adyenPaymentMethodType === 'googlepay' || this.opts.adyenPaymentMethodType === 'paywithgoogle';
        },

        onAdditionalDetails: function (additionalData) {
            let me = this;

            if (me.paymentData) {
                additionalData.paymentData = me.paymentData

                if (additionalData.details.paymentSource === 'paypal') {
                    let expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector);

                    additionalData.adyenShippingAddress = expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val();
                    additionalData.adyenBillingAddress = expressCheckoutForm.find(me.opts.billingAddressInputSelector).val();
                    additionalData.adyenEmail = expressCheckoutForm.find(me.opts.emailInputSelector).val();
                }
            }
            $.ajax({
                method: 'POST',
                dataType: 'json',
                url: me.opts.additionalDataUrl + "/signature/" + me.signature + "/reference/" + me.reference + '/isXHR/1',
                data: additionalData,
                success: function (response) {
                    window.location.href = response.nextStepUrl;
                },
                error: function () {
                    window.location.href = me.opts.checkoutShippingPaymentUrl;
                }
            });
        },

        /**
         * Google Pay onAuthorized callback (Adyen Web v6).
         *
         * Adyen Web v6 always handles Google's onPaymentAuthorized itself and never calls a merchant
         * paymentDataCallbacks.onPaymentAuthorized, so the guest shopper details (email, shipping address)
         * are read here and the express checkout form is posted right after. The component state (Google Pay
         * token) is already stored at this point, by the onChange Adyen Web triggers just before onAuthorized.
         *
         * @param data {authorizedEvent: object, billingAddress: object|undefined, deliveryAddress: object|undefined}
         *             authorizedEvent is the raw Google Pay PaymentData.
         * @param actions {resolve: function, reject: function}
         */
        onAuthorized: function (data, actions) {
            let me = this,
                paymentData = (data && data.authorizedEvent) || {},
                shippingAddress = paymentData.shippingAddress;

            if (!me.opts.userLoggedIn && shippingAddress) {
                let expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector),
                    nameParts = (shippingAddress.name || '').trim().split(/\s+/);

                me.opts.shippingAddress = {
                    firstName: nameParts.shift() || '',
                    lastName: nameParts.join(' '),
                    street: shippingAddress.address1,
                    zipCode: shippingAddress.postalCode,
                    city: shippingAddress.locality,
                    country: shippingAddress.countryCode,
                    phone: shippingAddress.phoneNumber
                };
                expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
                expressCheckoutForm.find(me.opts.billingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
                expressCheckoutForm.find(me.opts.emailInputSelector).val(paymentData.email || '');

                let stateData = me.checkoutController.getPaymentMethodStateData();
                if (stateData && !me.guestFormSubmitted) {
                    me.guestFormSubmitted = true;
                    expressCheckoutForm.find(me.opts.stateDataInputSelector).val(stateData);
                    expressCheckoutForm.submit();
                }
            }

            if (actions && typeof actions.resolve === 'function') {
                actions.resolve();
            }
        },

        onPaymentDataChanged: function (intermediatePaymentData) {
            let me = this;

            return new Promise(async resolve => {
                const {shippingAddress} = intermediatePaymentData;
                const paymentDataRequestUpdate = {};
                let amount = 0,
                    expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector);

                me.opts.shippingAddress = {
                    zipCode: shippingAddress.postalCode,
                    city: shippingAddress.locality,
                    country: shippingAddress.countryCode,
                };
                expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));

                var url = me.opts.checkoutConfigUrl;
                $.ajax({
                    type: "POST",
                    url: url + '/isXHR/1',
                    data: expressCheckoutForm.serialize(),
                    success: function (response) {
                        amount = parseInt(response.amount) / 100;

                        paymentDataRequestUpdate.newTransactionInfo = {
                            currencyCode: response.currency,
                            totalPriceStatus: "FINAL",
                            totalPrice: (amount).toString(),
                            totalPriceLabel: "Total",
                            countryCode: response.country,
                        };
                        resolve(paymentDataRequestUpdate);
                    },
                    error: function (response) {
                        paymentDataRequestUpdate.error = {
                            reason: "SHIPPING_ADDRESS_UNSERVICEABLE",
                            message: (response.responseJSON && response.responseJSON.message)
                                || "Cannot ship to the selected address",
                            intent: "SHIPPING_ADDRESS"
                        };
                        resolve(paymentDataRequestUpdate);
                    }
                });
            });
        },

        onApplePayPaymentAuthorized: function (resolve, reject, event) {
            let me = this;

            let expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector);
            let shippingContact = event.payment.shippingContact;
            me.opts.shippingAddress = {
                firstName: shippingContact.givenName,
                lastName: shippingContact.familyName,
                street: shippingContact.addressLines.length > 0 ? shippingContact.addressLines[0] : '',
                city: shippingContact.locality,
                country: shippingContact.countryCode,
                zipCode: shippingContact.postalCode,
                phone: shippingContact.phoneNumber,
            };

            expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
            expressCheckoutForm.find(me.opts.billingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
            expressCheckoutForm.find(me.opts.emailInputSelector).val(JSON.stringify(shippingContact.emailAddress));

            if (!me.checkoutController.getPaymentMethodStateData()) {
                return;
            }

            expressCheckoutForm.find(me.opts.stateDataInputSelector).val(me.checkoutController.getPaymentMethodStateData());
            var url = expressCheckoutForm.attr('action');
            $.ajax({
                type: "POST",
                url: url + '/isXHR/1',
                data: expressCheckoutForm.serialize(),
                success: function (response) {
                    if (response.nextStepUrl.includes('checkout/finish')) {
                        resolve(window.ApplePaySession.STATUS_SUCCESS);
                        window.location.href = response.nextStepUrl;
                    } else {
                        reject(window.ApplePaySession.STATUS_FAILURE);
                        window.location.href = response.nextStepUrl;
                    }
                },
                error: function () {
                    reject(window.ApplePaySession.STATUS_FAILURE);
                    window.location.reload();
                }
            });
        },

        onShippingContactSelected: function (resolve, reject, event) {
            let me = this;

            let expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector);
            let address = event.shippingContact;
            let amount = 0;

            me.opts.shippingAddress = {
                city: address.locality,
                country: address.countryCode,
                zipCode: address.postalCode,
            };

            expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
            expressCheckoutForm.find(me.opts.billingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));

            var url = me.opts.checkoutConfigUrl;
            $.ajax({
                type: "POST",
                url: url + '/isXHR/1',
                data: expressCheckoutForm.serialize(),
                success: function (response) {
                    amount = parseInt(response.amount) / 100;
                    let applePayShippingMethodUpdate = {};

                    applePayShippingMethodUpdate.newTotal = {
                        type: 'final',
                        label: 'Total amount',
                        amount: (amount).toString()
                    };

                    resolve(applePayShippingMethodUpdate);
                },
                error: function (response) {
                    let update = {
                        newTotal: {
                            type: 'final',
                            label: 'Total amount',
                            amount: (amount).toString()
                        },
                        errors: [new ApplePayError(
                            'shippingContactInvalid',
                            'countryCode',
                            response.responseJSON.message ?? 'Error')
                        ]
                    };
                    resolve(update);
                }
            });
        },

        /**
         * PayPal express onAuthorized callback (Adyen Web v6).
         *
         * @param data {authorizedEvent: object, billingAddress: object|undefined, deliveryAddress: object|undefined}
         *             authorizedEvent is the raw PayPal order; billingAddress and deliveryAddress are in Adyen address
         *             format (street, city, postalCode, country, ...). PayPal usually provides only the country of the
         *             payer, so the billing address falls back to the delivery address.
         * @param actions {resolve: function, reject: function}
         */
        onShopperDetails: function (data, actions) {
            let me = this,
                expressCheckoutForm = me.$el.closest(me.opts.confirmFormSelector),
                order = (data && data.authorizedEvent) || {},
                payer = order.payer || {},
                payerName = payer.name || {},
                phone = payer.phone && payer.phone.phone_number ? (payer.phone.phone_number.national_number || '') : '',
                deliveryAddress = (data && data.deliveryAddress) || (data && data.billingAddress) || {},
                billingAddress = data && data.billingAddress && data.billingAddress.street ? data.billingAddress : deliveryAddress,
                firstName = payerName.given_name || '',
                lastName = payerName.surname || '';

            if (!firstName && deliveryAddress.firstName) {
                let nameParts = String(deliveryAddress.firstName).trim().split(' ');
                firstName = nameParts.shift();
                lastName = nameParts.join(' ');
            }

            // Without an email and a shippable address the server cannot create the guest customer
            if (!payer.email_address || !deliveryAddress.country || !deliveryAddress.street) {
                actions.reject();

                return;
            }

            let toAddress = function (address) {
                return {
                    firstName: firstName,
                    lastName: lastName,
                    street: address.street || '',
                    zipCode: address.postalCode || '',
                    city: address.city || '',
                    country: address.country || '',
                    phone: phone
                };
            };

            me.opts.shippingAddress = toAddress(deliveryAddress);
            me.opts.billingAddress = toAddress(billingAddress);

            expressCheckoutForm.find(me.opts.shippingAddressInputSelector).val(JSON.stringify(me.opts.shippingAddress));
            expressCheckoutForm.find(me.opts.billingAddressInputSelector).val(JSON.stringify(me.opts.billingAddress));
            expressCheckoutForm.find(me.opts.emailInputSelector).val(JSON.stringify(payer.email_address));

            actions.resolve();
        },

        onShippingAddressChanged: function (data, actions, component) {
            let me = this;
            var url = me.opts.paypalUpdateOrder;

            $.ajax({
                type: "POST",
                url: url + '/isXHR/1',
                data: {
                    shippingAddress: data.shippingAddress,
                    paymentData: component.paymentData,
                    pspReference: me.pspReference
                },
                success: function (response) {
                    if (response.paymentData) {
                        component.updatePaymentData(response.paymentData);
                        actions.resolve();

                        return;
                    }

                    actions.reject();
                },
                error: function (response) {
                    actions.reject();
                }
            });
        }
    });
})(jQuery);
