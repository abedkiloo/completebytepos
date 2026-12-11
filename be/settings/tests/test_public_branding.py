"""Tests for the public POS landing branding endpoint (``GET /api/settings/branding/``)."""

import os
from unittest import mock

from rest_framework.test import APITestCase

from settings.models import StoreSettings
from settings.store_settings_helpers import DEFAULT_STORE_NAME


class PublicBrandingAPITests(APITestCase):
    """Unauthenticated landing branding reflects StoreSettings and env overrides."""

    url = '/api/settings/branding/'

    def test_anonymous_get_returns_default_branding_without_secrets(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['store_name'], DEFAULT_STORE_NAME)
        self.assertEqual(response.data['logo_url'], '')
        self.assertEqual(set(response.data.keys()), {'store_name', 'logo_url', 'tagline'})

    def test_custom_store_name_in_settings_is_returned(self):
        store = StoreSettings.load()
        store.store_name = 'Koola Byte POS'
        store.save(update_fields=['store_name'])

        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['store_name'], 'Koola Byte POS')

    def test_env_default_store_name_applies_when_settings_still_default(self):
        with mock.patch.dict(os.environ, {'DEFAULT_STORE_NAME': 'Koola Byte POS', 'BRAND_TAGLINE': 'Fast Retail'}):
            response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['store_name'], 'Koola Byte POS')
        self.assertEqual(response.data['tagline'], 'Fast Retail')

    def test_security_post_is_not_allowed_anonymously(self):
        response = self.client.post(self.url, {'store_name': 'Hacked'}, format='json')
        self.assertEqual(response.status_code, 405)
