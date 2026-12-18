//SPDX-License-Identifier: Unlicense
pragma solidity >=0.8.7;

interface IApprove {
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IIncrement {
    function incrementCounter() external returns (uint256);
}

// A wallet that reverts on a bad signature, as Safe does, instead of
// returning a non-magic value.
contract TestERC1271RevertingWallet {
    error NotOrderSigner();

    address public immutable orderSigner = msg.sender;
    bool public customError;

    function setCustomError(bool enabled) external {
        require(msg.sender == orderSigner);
        customError = enabled;
    }

    function incrementCounter(address seaport) external {
        require(msg.sender == orderSigner);
        IIncrement(seaport).incrementCounter();
    }

    function approveToken(address token, address spender, uint256 amount) external {
        require(msg.sender == orderSigner);
        IApprove(token).approve(spender, amount);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        bytes32 r = bytes32(signature[0:32]);
        bytes32 vs = bytes32(signature[32:64]);
        bytes32 s = vs & bytes32(uint256(type(uint256).max >> 1));
        uint8 v = signature.length == 65 ? uint8(signature[64]) : uint8(uint256(vs) >> 255) + 27;
        if (ecrecover(hash, v, r, s) != orderSigner) {
            if (customError) revert NotOrderSigner();
            revert("GS026");
        }
        return 0x1626ba7e;
    }
}
