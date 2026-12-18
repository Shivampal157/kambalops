// KambalOps operational authorization rules (evaluated via cedarpy).

@id("permit-standard-volunteer-claim")
permit(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    principal.verified == true &&
    resource.tier == "STANDARD" &&
    context.requested_qty > 0 &&
    context.requested_qty <= principal.vehicle_capacity &&
    context.active_claims < 2
};

@id("permit-night-captain-emergency-claim")
permit(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    principal.verified == true &&
    principal.role == "NIGHT_CAPTAIN" &&
    (resource.tier == "EMERGENCY_RESERVE" || resource.tier == "STANDARD") &&
    context.requested_qty > 0 &&
    context.requested_qty <= principal.vehicle_capacity &&
    context.active_claims < 4
};

@id("forbid-unverified-volunteer")
forbid(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    principal.verified == false
};

@id("forbid-regular-volunteer-emergency-reserve")
forbid(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    resource.tier == "EMERGENCY_RESERVE" &&
    principal.role != "NIGHT_CAPTAIN"
};

@id("forbid-exceeding-vehicle-capacity")
forbid(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    context.requested_qty > principal.vehicle_capacity
};

@id("forbid-anti-hoarding-limit")
forbid(
    principal,
    action == Action::"claimBundle",
    resource
)
when {
    principal.role != "NIGHT_CAPTAIN" &&
    context.active_claims >= 2
};

@id("permit-delivery-confirmation")
permit(
    principal,
    action == Action::"confirmDelivery",
    resource
)
when {
    principal.verified == true &&
    (resource.claimed_by == principal || principal.role == "NIGHT_CAPTAIN")
};

@id("permit-agent-or-captain-reroute")
permit(
    principal,
    action == Action::"rerouteDispatch",
    resource
)
when {
    principal.role == "STRANDS_AGENT" || principal.role == "NIGHT_CAPTAIN"
};
