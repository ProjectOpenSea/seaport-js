//SPDX-License-Identifier: Unlicense
pragma solidity >=0.8.7;

import {ItemType} from "seaport-types/src/lib/ConsiderationEnums.sol";
import {SpentItem, ReceivedItem} from "seaport-types/src/lib/ConsiderationStructs.sol";

interface IMintableERC721 {
    function mint(address to, uint256 tokenId) external returns (bool);

    function setApprovalForAll(address operator, bool approved) external;
}

interface IMintableERC1155 {
    function mint(address to, uint256 tokenId, uint256 amount) external returns (bool);

    function setApprovalForAll(address operator, bool approved) external;
}

// Mints the ERC721 or ERC1155 it sells, and approves Seaport for it, only when Seaport
// asks it to generate the order. Before a fill it holds and approves nothing.
contract TestContractOfferer {
    receive() external payable {}

    function generateOrder(
        address,
        SpentItem[] calldata minimumReceived,
        SpentItem[] calldata maximumSpent,
        bytes calldata
    ) external returns (SpentItem[] memory offer, ReceivedItem[] memory consideration) {
        offer = minimumReceived;
        for (uint256 i = 0; i < offer.length; i++) {
            if (offer[i].itemType == ItemType.ERC1155) {
                IMintableERC1155 erc1155 = IMintableERC1155(offer[i].token);
                erc1155.mint(address(this), offer[i].identifier, offer[i].amount);
                erc1155.setApprovalForAll(msg.sender, true);
                continue;
            }
            IMintableERC721 token = IMintableERC721(offer[i].token);
            token.mint(address(this), offer[i].identifier);
            token.setApprovalForAll(msg.sender, true);
        }
        consideration = new ReceivedItem[](maximumSpent.length);
        for (uint256 i = 0; i < maximumSpent.length; i++) {
            consideration[i] = ReceivedItem(
                maximumSpent[i].itemType,
                maximumSpent[i].token,
                maximumSpent[i].identifier,
                maximumSpent[i].amount,
                payable(address(this))
            );
        }
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function ratifyOrder(
        SpentItem[] calldata,
        ReceivedItem[] calldata,
        bytes calldata,
        bytes32[] calldata,
        uint256
    ) external pure returns (bytes4) {
        return this.ratifyOrder.selector;
    }
}
