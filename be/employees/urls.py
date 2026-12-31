"""
Employee directory and one-day leave HTTP routes.

Leave:
    - ``/leave-requests/`` list and file
    - ``/leave-requests/<id>/decide/`` approve or decline
    - ``/leave-requests/<id>/note/`` edit the manager note after a decision
    - ``/leave-allowance/`` monthly days
    - ``/leave-coverage/`` week grid
"""

from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import EmployeeViewSet
from .leave_views import (
    LeaveAllowanceView,
    LeaveCoverageView,
    LeaveDecisionNoteView,
    LeaveDecisionView,
    LeaveRequestListView,
)

router = DefaultRouter()
router.register(r'employees', EmployeeViewSet, basename='employee')

urlpatterns = [
    path('leave-requests/', LeaveRequestListView.as_view(), name='leave-requests'),
    path('leave-allowance/', LeaveAllowanceView.as_view(), name='leave-allowance'),
    path('leave-coverage/', LeaveCoverageView.as_view(), name='leave-coverage'),
    path('leave-requests/<int:pk>/decide/', LeaveDecisionView.as_view(), name='leave-decide'),
    path('leave-requests/<int:pk>/note/', LeaveDecisionNoteView.as_view(), name='leave-note'),
    path('', include(router.urls)),
]
