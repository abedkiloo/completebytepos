"""URL routes for the warehouse Store API."""

from django.urls import include, path
from rest_framework.routers import DefaultRouter

from store.views import StoreViewSet

router = DefaultRouter()
router.register(r'', StoreViewSet, basename='store')

urlpatterns = [
    path('', include(router.urls)),
]
